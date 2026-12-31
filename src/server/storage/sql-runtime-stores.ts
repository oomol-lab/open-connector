/**
 * SQL-backed runtime stores shared by SQLite, Cloudflare D1, and PostgreSQL backends.
 */
import type { TokenPolicy } from "../../core/action-policy.ts";
import type {
  IMarketplaceStore,
  ProviderPreference,
  StoredMarketplaceConfig,
} from "../../marketplace/marketplace-service.ts";
import type { IOAuthClientConfigStore, OAuthClientConfig } from "../../oauth/oauth-client-config-service.ts";
import type { ISecretCodec } from "../secrets/secret-codec-core.ts";
import type {
  CompleteIdempotencyInput,
  IdempotencyClaimInput,
  IdempotencyClaimResult,
  IIdempotencyStore,
} from "./idempotency-store.ts";
import type { IRuntimePolicyStore, RuntimePolicyRecord } from "./runtime-policy-store.ts";
import type { SqlStoreExecutor } from "./runtime-sql.ts";
import type {
  IRunLogStore,
  RunLog,
  RunLogListInput,
  RunLogPage,
  RunLogStats,
  RunLogStatsInput,
  RunLogWriteResult,
} from "./runtime-store.ts";
import type { IRuntimeTokenStore, RuntimeTokenRecord } from "./runtime-token-service.ts";

import { parseRuntimeActionHttpResult } from "../api/runtime-api.ts";
import {
  decodeOAuthClientConfigs,
  insertRuntimeToken,
  listRunLogs,
  parseJson,
  readRunLogRow,
  readRuntimePolicyRow,
  readRuntimeTokenRow,
  readString,
  runtimeTokenColumns,
  updateRuntimeTokenPolicy,
} from "./runtime-sql.ts";

export class SqlMarketplaceStore implements IMarketplaceStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async getConfig(): Promise<StoredMarketplaceConfig | undefined> {
    const row = await this.sql.first("select value from marketplace_config where id = 1");
    return row ? parseJson<StoredMarketplaceConfig>(readString(row, "value")) : undefined;
  }

  async setConfig(config: StoredMarketplaceConfig): Promise<void> {
    await this.sql.run(
      "insert into marketplace_config (id, value) values (1, ?) on conflict(id) do update set value = excluded.value",
      [JSON.stringify(config)],
    );
  }

  async deleteConfig(): Promise<void> {
    await this.sql.run("delete from marketplace_config where id = 1");
  }

  async listProviderPreferences(): Promise<ProviderPreference[]> {
    const rows = await this.sql.all(
      "select service, enabled, created_at, updated_at from provider_preferences order by service",
    );
    return rows.map((row) => ({
      service: readString(row, "service"),
      enabled: row.enabled === true || row.enabled === 1,
      createdAt: readString(row, "created_at"),
      updatedAt: readString(row, "updated_at"),
    }));
  }

  async setProviderPreference(preference: ProviderPreference): Promise<void> {
    const enabled = this.sql.dialect === "postgres" ? preference.enabled : preference.enabled ? 1 : 0;
    await this.sql.run(
      "insert into provider_preferences (service, enabled, created_at, updated_at) values (?, ?, ?, ?) on conflict(service) do update set enabled = excluded.enabled, updated_at = excluded.updated_at",
      [preference.service, enabled, preference.createdAt, preference.updatedAt],
    );
  }
}

export class SqlOAuthClientConfigStore implements IOAuthClientConfigStore {
  private readonly sql: SqlStoreExecutor;
  private readonly secretCodec: ISecretCodec;

  constructor(sql: SqlStoreExecutor, secretCodec: ISecretCodec) {
    this.sql = sql;
    this.secretCodec = secretCodec;
  }

  async get(service: string): Promise<OAuthClientConfig | undefined> {
    const row = await this.sql.first("select value from oauth_client_configs where service = ?", [service]);
    return row ? parseJson<OAuthClientConfig>(await this.secretCodec.decode(readString(row, "value"))) : undefined;
  }

  async set(config: OAuthClientConfig): Promise<void> {
    await this.sql.run(
      `
        insert into oauth_client_configs (service, value, updated_at)
        values (?, ?, ?)
        on conflict(service) do update set client_ref=null, value = excluded.value, updated_at = excluded.updated_at
      `,
      [config.service, await this.secretCodec.encode(JSON.stringify(config)), new Date().toISOString()],
    );
  }

  async delete(service: string): Promise<void> {
    await this.sql.run("delete from oauth_client_configs where service = ?", [service]);
  }

  async list(excludedServices?: ReadonlySet<string>): Promise<OAuthClientConfig[]> {
    const rows = await this.sql.all("select service, value from oauth_client_configs order by service");
    return decodeOAuthClientConfigs(rows, this.secretCodec, excludedServices);
  }
}

const selectAllTokensSql = `
  select ${runtimeTokenColumns}
  from runtime_tokens
  order by created_at desc, id desc
`;
const selectTokenByHashSql = `
  select ${runtimeTokenColumns}
  from runtime_tokens
  where token_hash = ?
`;
const selectTokenByIdSql = `
  select ${runtimeTokenColumns}
  from runtime_tokens
  where id = ?
`;

export class SqlRuntimeTokenStore implements IRuntimeTokenStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async add(record: RuntimeTokenRecord): Promise<void> {
    const { sql, values } = insertRuntimeToken(record);
    await this.sql.run(sql, values);
  }

  async list(): Promise<RuntimeTokenRecord[]> {
    const rows = await this.sql.all(selectAllTokensSql);
    return rows.map(readRuntimeTokenRow);
  }

  async hasAny(): Promise<boolean> {
    const row = await this.sql.first("select 1 from runtime_tokens limit 1");
    return row !== undefined;
  }

  async findByHash(tokenHash: string): Promise<RuntimeTokenRecord | undefined> {
    const row = await this.sql.first(selectTokenByHashSql, [tokenHash]);
    return row ? readRuntimeTokenRow(row) : undefined;
  }

  async findById(id: string): Promise<RuntimeTokenRecord | undefined> {
    const row = await this.sql.first(selectTokenByIdSql, [id]);
    return row ? readRuntimeTokenRow(row) : undefined;
  }

  async updatePolicy(id: string, policy: TokenPolicy): Promise<RuntimeTokenRecord | undefined> {
    const { sql, values } = updateRuntimeTokenPolicy(id, policy);
    const row = await this.sql.first(sql, values);
    return row ? readRuntimeTokenRow(row) : undefined;
  }

  async revoke(id: string): Promise<boolean> {
    return (await this.sql.run("delete from runtime_tokens where id = ?", [id])) > 0;
  }

  async markUsed(id: string, usedAt: string): Promise<void> {
    await this.sql.run("update runtime_tokens set last_used_at = ? where id = ?", [usedAt, id]);
  }
}

export class SqlRuntimePolicyStore implements IRuntimePolicyStore {
  private readonly sql: SqlStoreExecutor;

  constructor(sql: SqlStoreExecutor) {
    this.sql = sql;
  }

  async get(): Promise<RuntimePolicyRecord | undefined> {
    const row = await this.sql.first("select value, updated_at from runtime_policy where id = 1");
    return row ? readRuntimePolicyRow(row) : undefined;
  }

  async set(record: RuntimePolicyRecord): Promise<void> {
    await this.sql.run(
      `
        insert into runtime_policy (id, value, updated_at)
        values (1, ?, ?)
        on conflict(id) do update set value = excluded.value, updated_at = excluded.updated_at
      `,
      [JSON.stringify(record.rules), record.updatedAt],
    );
  }
}

export class SqlIdempotencyStore implements IIdempotencyStore {
  private readonly sql: SqlStoreExecutor;
  private readonly secretCodec: ISecretCodec;

  constructor(sql: SqlStoreExecutor, secretCodec: ISecretCodec) {
    this.sql = sql;
    this.secretCodec = secretCodec;
  }

  async claim(input: IdempotencyClaimInput): Promise<IdempotencyClaimResult> {
    // Run expiry sweep, conflict-safe insert, and existing-row lookup in one atomic
    // transaction so a concurrent expiry sweep cannot delete a competing row between
    // the insert conflict and the read.
    const results = await this.sql.batch([
      {
        sql: "delete from idempotency_records where expires_at <= ?",
        values: [input.now],
      },
      {
        sql: `
          insert into idempotency_records (
            key_hash, claim_id, request_hash, state, response_value, created_at, expires_at
          )
          values (?, ?, ?, 'in_progress', null, ?, ?)
          on conflict(key_hash) do nothing
          returning claim_id
        `,
        values: [input.keyHash, input.claimId, input.requestHash, input.now, input.expiresAt],
      },
      {
        sql: "select request_hash, state, response_value from idempotency_records where key_hash = ?",
        values: [input.keyHash],
      },
    ]);

    if ((results[1]?.length ?? 0) > 0) {
      return { kind: "acquired" };
    }
    const row = results[2]?.[0];
    if (!row) {
      throw new Error("Idempotency record disappeared while claiming it.");
    }
    if (readString(row, "request_hash") !== input.requestHash) {
      return { kind: "conflict" };
    }
    if (readString(row, "state") === "in_progress") {
      return { kind: "in_progress" };
    }

    return {
      kind: "completed",
      response: parseRuntimeActionHttpResult(
        parseJson(await this.secretCodec.decode(readString(row, "response_value"))),
      ),
    };
  }

  async complete(input: CompleteIdempotencyInput): Promise<boolean> {
    const changes = await this.sql.run(
      `
        update idempotency_records
        set state = 'completed', response_value = ?, expires_at = ?
        where key_hash = ?
          and claim_id = ?
          and request_hash = ?
          and state = 'in_progress'
      `,
      [
        await this.secretCodec.encode(JSON.stringify(input.response)),
        input.expiresAt,
        input.keyHash,
        input.claimId,
        input.requestHash,
      ],
    );
    return changes > 0;
  }
}

export class SqlRunLogStore implements IRunLogStore {
  private readonly sql: SqlStoreExecutor;
  private readonly limit: number;

  constructor(sql: SqlStoreExecutor, limit: number) {
    this.sql = sql;
    this.limit = limit;
  }

  async add(run: RunLog): Promise<RunLogWriteResult> {
    await this.sql.run(
      `
        insert into runs (id, service, action_id, caller, started_at, completed_at, ok, value, scope)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(id) do update set
          scope = excluded.scope,
          service = excluded.service,
          action_id = excluded.action_id,
          caller = excluded.caller,
          started_at = excluded.started_at,
          completed_at = excluded.completed_at,
          ok = excluded.ok,
          value = excluded.value
      `,
      [
        run.id,
        run.service,
        run.actionId,
        run.caller,
        run.startedAt,
        run.completedAt,
        run.ok ? 1 : 0,
        JSON.stringify(run),
        run.scope ?? null,
      ],
    );

    const offsetClause = this.sql.dialect === "postgres" ? "offset ?" : "limit -1 offset ?";
    try {
      await this.sql.run(
        `
          delete from runs
          where id in (
            select id from runs
            order by started_at desc, id desc
            ${offsetClause}
          )
        `,
        [this.limit],
      );
      return { retentionApplied: true };
    } catch {
      return { retentionApplied: false };
    }
  }

  async get(id: string): Promise<RunLog | undefined> {
    const row = await this.sql.first("select service, value from runs where id = ?", [id]);
    return row ? readRunLogRow(row) : undefined;
  }

  async list(input: RunLogListInput = {}): Promise<RunLogPage> {
    return listRunLogs(
      input,
      this.limit,
      () => "?",
      (sql, values) => this.sql.all(sql, values),
    );
  }

  async stats({ days, scope }: RunLogStatsInput): Promise<RunLogStats> {
    // One bound calendar keeps even a year below D1's parameter limit. Drive indexed
    // started_at ranges from the calendar, without reading the serialized audit payload.
    const postgres = this.sql.dialect === "postgres";
    const calendar = postgres ? "json_array_elements(?::json)" : "json_each(?)";
    const duration = postgres
      ? "extract(epoch from (completed_at::timestamptz - started_at::timestamptz)) * 1000"
      : "round((julianday(completed_at) - julianday(started_at)) * 86400000)";
    const values = [JSON.stringify(days)];
    if (scope !== undefined) values.push(scope);
    const rows = await this.sql.all(
      `
        with days as (
          select value ->> 'date' as day, value ->> 'start' as start_at, value ->> 'end' as end_at
          from ${calendar}
        )
        select day, service, count(*) as total, sum(1 - ok) as failed, sum(${duration}) as duration_ms
        from days cross join runs
        where started_at >= start_at and started_at < end_at ${scope === undefined ? "" : "and scope = ?"}
        group by day, service
        order by max(started_at) desc, service
      `,
      values,
    );
    return {
      dates: days.map((day) => day.date),
      retentionLimit: this.limit,
      buckets: rows.map((row) => ({
        date: readString(row, "day"),
        service: readString(row, "service"),
        total: Number(row.total),
        failed: Number(row.failed),
        durationMs: Number(row.duration_ms),
      })),
    };
  }

  async deleteByScope(scope: string): Promise<number> {
    return this.sql.run("delete from runs where scope = ?", [scope]);
  }
}
