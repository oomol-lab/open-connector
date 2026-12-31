import type {
  IConnectionStore,
  ConnectionRevision,
  StoredConnection,
  StoredLocalConnection,
} from "../../connection-store.ts";
import type { ScopeFilter } from "../../core/scope.ts";
import type { ResolvedCredential } from "../../core/types.ts";
import type { ISecretCodec } from "../secrets/secret-codec-core.ts";
import type { RequestTransaction } from "./connection-request-store.ts";
import type { RuntimeRow } from "./runtime-sql.ts";

import { ConnectionError } from "../../connection-error.ts";
import { credentialClientRef } from "../../oauth/oauth-client-config-service.ts";
import { GrantRefreshInProgress } from "../../oauth/provider-grant.ts";
import { HttpRequestError } from "../api/http-utils.ts";
import { initializeRetirement, lockRetirement, retirementMatches } from "./connection-retirement.ts";
import { SqlProviderGrantStore } from "./provider-grant-store.ts";
import { queueSaasConnections, readSaasConnection } from "./saas-project-store.ts";

const selectConnections = `select *, (select status from provider_oauth_grants where id=connections.oauth_grant_id and scope is null) as grant_status from connections`;

/** Connection writes share the request transaction so replacing/deleting remote references cannot lose cleanup work. */
export class SqlConnectionStore implements IConnectionStore {
  private readonly transaction: RequestTransaction;
  private readonly codec: ISecretCodec;

  readonly grants: SqlProviderGrantStore;
  constructor(transaction: RequestTransaction, codec: ISecretCodec, postgres = false) {
    this.grants = new SqlProviderGrantStore(transaction, codec, postgres);
    this.transaction = transaction;
    this.codec = codec;
  }

  private async read(row: RuntimeRow): Promise<StoredConnection> {
    if (row.source === "saas") {
      if (row.oauth_grant_id != null) throw new ConnectionError("connection_changed", "Invalid SaaS connection.");
      return readSaasConnection(row, this.codec);
    }
    const credential = JSON.parse(await this.codec.decode(row.value as string)) as StoredLocalConnection["credential"];
    if (credential.authType === "oauth_grant") {
      if (credential.grantId !== row.oauth_grant_id || row.scope != null || !row.grant_status || row.source !== "local")
        throw new ConnectionError("connection_changed", "Invalid shared OAuth reference.");
      credential.metadata.oauthReauthRequired = row.grant_status !== "active";
    } else if (row.oauth_grant_id != null)
      throw new ConnectionError("connection_changed", "Missing shared OAuth reference.");
    return {
      id: row.id as string,
      revision: row.revision as string,
      service: row.service as string,
      connectionName: row.connection_name as string,
      credential,
      ...(typeof row.scope === "string" ? { scope: row.scope } : {}),
    };
  }

  async get(service: string, connectionName: string, within?: ScopeFilter): Promise<StoredConnection | undefined> {
    return this.selectOne("service = ? and connection_name = ?", [service, connectionName], within);
  }

  async getById(id: string, within?: ScopeFilter): Promise<StoredConnection | undefined> {
    return this.selectOne("id = ?", [id], within);
  }

  async revocationCandidates(services: string[], within?: ScopeFilter): Promise<StoredConnection[] | undefined> {
    const match = "source='local' and service in (" + services.map(() => "?").join(",") + ")";
    const candidates = scopeWhere(match, services, within);
    const [rows, other] = await this.transaction([
      { sql: `${selectConnections} where ${candidates.sql}`, values: candidates.values },
      ...(within
        ? [
            {
              sql: `select 1 from connections where ${match} and scope is distinct from ? limit 1`,
              values: [...services, within.scope ?? null],
            },
          ]
        : []),
    ]);
    if (other?.length) return undefined;
    return Promise.all(rows.map((row) => this.read(row)));
  }

  async list(within?: ScopeFilter): Promise<StoredConnection[]> {
    const where = scopeWhere("1 = 1", [], within);
    const [rows] = await this.transaction([
      {
        sql: `${selectConnections} where ${where.sql} order by service, connection_name`,
        values: where.values,
      },
    ]);
    return Promise.all(rows.map((row) => this.read(row)));
  }

  private async selectOne(
    sql: string,
    values: (string | number | null)[],
    within?: ScopeFilter,
  ): Promise<StoredConnection | undefined> {
    const where = scopeWhere(sql, values, within);
    const [[row]] = await this.transaction([
      {
        sql: `${selectConnections} where ${where.sql}`,
        values: where.values,
      },
    ]);
    return row ? this.read(row) : undefined;
  }

  async getRetirementGeneration(service: string, connectionName: string): Promise<string> {
    const [, [row]] = await this.transaction([
      initializeRetirement(service, connectionName, crypto.randomUUID()),
      {
        sql: "select generation from connection_retirements where service = ? and connection_name = ?",
        values: [service, connectionName],
      },
    ]);
    return row.generation as string;
  }

  async set(
    service: string,
    connectionName: string,
    credential: ResolvedCredential,
    scope?: string,
  ): Promise<StoredLocalConnection> {
    const stored = await this.writeCredential(service, connectionName, credential, undefined, scope);
    if (!stored) throw new Error("Connection upsert did not return the stored row.");
    return stored;
  }

  async setIfCurrentGeneration(
    service: string,
    connectionName: string,
    credential: ResolvedCredential,
    retirementGeneration: string,
    scope?: string,
  ): Promise<StoredLocalConnection | undefined> {
    return this.writeCredential(service, connectionName, credential, retirementGeneration, scope);
  }

  private async writeCredential(
    service: string,
    connectionName: string,
    credential: ResolvedCredential,
    retirementGeneration?: string,
    scope?: string,
  ): Promise<StoredLocalConnection | undefined> {
    const fence =
      retirementGeneration === undefined
        ? { sql: "1 = 1", values: [] }
        : retirementMatches(service, connectionName, retirementGeneration);
    const value = await this.codec.encode(JSON.stringify(credential));
    const [[accepted], , , [row], [existing]] = await this.transaction([
      retirementGeneration === undefined
        ? { sql: "select 1", values: [] }
        : lockRetirement(service, connectionName, retirementGeneration),
      {
        sql: "update connections set revision = revision where service = ? and connection_name = ?",
        values: [service, connectionName],
      },
      // A SaaS connection is unscoped, so only an unscoped write may replace it.
      queueSaasConnections(`service = ? and connection_name = ? and scope is not distinct from ? and ${fence.sql}`, [
        service,
        connectionName,
        scope ?? null,
        ...fence.values,
      ]),
      {
        sql: `insert into connections (id, revision, service, connection_name, value, updated_at, provider_account_id, scope,client_ref)
          select ?, ?, ?, ?, ?, ?, ?, ?, ? where ${fence.sql} on conflict (service, connection_name) do update set
          revision = excluded.revision, value = excluded.value, updated_at = excluded.updated_at, scope = excluded.scope,
          source = 'local', oauth_grant_id = null,client_ref=excluded.client_ref, managed_project_id = null, provider_config_id = null, external_user_id = null,
          remote_account_id = null, local_request_id = null, provider_account_id = excluded.provider_account_id
          where connections.scope is not distinct from excluded.scope
          and (not exists (select 1 from trigger_subscriptions where connection_id = connections.id and mode <> 'resource-set' and status in ('active', 'deleting'))
          or (connections.provider_account_id is not null and connections.provider_account_id = excluded.provider_account_id)) returning id, revision`,
        values: [
          crypto.randomUUID(),
          crypto.randomUUID(),
          service,
          connectionName,
          value,
          new Date().toISOString(),
          credential.authType !== "no_auth" && credential.metadata.providerAccountVerified === true
            ? credential.profile.accountId
            : null,
          scope ?? null,
          credentialClientRef(credential),
          ...fence.values,
        ],
      },
      {
        sql: "select scope from connections where service = ? and connection_name = ?",
        values: [service, connectionName],
      },
    ]);
    if (!accepted) return undefined;
    // Checked in the same transaction as the write, so two scopes racing for one name cannot take it over.
    if (!row && (existing?.scope ?? undefined) !== scope)
      throw new HttpRequestError(
        "connection_scope_conflict",
        `${service} connection ${connectionName} already exists in a different scope.`,
        409,
      );
    if (!row)
      throw new HttpRequestError(
        "connection_has_subscriptions",
        "Cancel or abandon remote Trigger subscriptions before replacing this connection.",
        409,
      );
    return {
      id: row.id as string,
      revision: row.revision as string,
      service,
      connectionName,
      credential,
      ...(scope === undefined ? {} : { scope }),
    };
  }

  async updateCredential(input: StoredLocalConnection, refresh = false): Promise<boolean> {
    const shared = input.credential.authType === "oauth_grant";
    if (shared && refresh) throw new Error("Shared credentials must refresh through their grant.");
    const value = await this.codec.encode(JSON.stringify(input.credential));
    const [, [row]] = await this.transaction([
      { sql: "update connections set revision = revision where id = ?", values: [input.id] },
      {
        sql: `update connections set revision = ?, value = ?, updated_at = ?,client_ref=?, provider_account_id = ?
        ${shared ? "" : ", oauth_grant_id = null"}
        where service = ? and connection_name = ? and id = ? and revision = ? and source = 'local'
        ${shared ? "and oauth_grant_id = ?" : refresh ? "and oauth_grant_id is null" : ""}
        and (? = 1 or not exists (select 1 from trigger_subscriptions where connection_id = connections.id and mode <> 'resource-set' and status in ('active', 'deleting'))
        or (provider_account_id is not null and provider_account_id = ?)) returning id`,
        values: [
          crypto.randomUUID(),
          value,
          new Date().toISOString(),
          credentialClientRef(input.credential),
          input.credential.authType !== "no_auth" && input.credential.metadata.providerAccountVerified === true
            ? input.credential.profile.accountId
            : null,
          input.service,
          input.connectionName,
          input.id,
          input.revision,
          ...(input.credential.authType === "oauth_grant" ? [input.credential.grantId] : []),
          refresh ? 1 : 0,
          input.credential.authType !== "no_auth" && input.credential.metadata.providerAccountVerified === true
            ? input.credential.profile.accountId
            : null,
        ],
      },
    ]);
    return row !== undefined;
  }

  async delete(
    service: string,
    connectionName: string,
    target?: ConnectionRevision,
    revokeOwner?: string,
  ): Promise<void> {
    // Only a matching, unblocked target can authorize this transaction's retirement and cleanup.
    const generation = crypto.randomUUID();
    const retirement = retirementMatches(service, connectionName, generation);
    const retired = `not exists (select 1 from connections where service = ? and connection_name = ?) and ${retirement.sql}`;
    const subscriptions = `exists (select 1 from trigger_subscriptions where connection_id = connections.id
      and mode <> 'resource-set' and status in ('active', 'deleting'))`;
    const eligible = target
      ? `exists (select 1 from connections where service = ? and connection_name = ? and id = ? and revision = ? and not ${subscriptions})`
      : `not exists (select 1 from connections where service = ? and connection_name = ? and ${subscriptions})`;
    const available = revokeOwner
      ? `and not exists (select 1 from provider_oauth_grants g join connections c on c.oauth_grant_id=g.id
      where c.service=? and c.connection_name=? and g.lease_until>${this.grants.now} and (select count(*) from connections where oauth_grant_id=g.id)=1)`
      : "";
    const eligibilityValues = target
      ? [service, connectionName, target.id, target.revision]
      : [service, connectionName];
    const results = await this.transaction([
      initializeRetirement(service, connectionName, crypto.randomUUID()),
      {
        sql: "update connection_retirements set generation = generation where service = ? and connection_name = ?",
        values: [service, connectionName],
      },
      {
        sql: "update connections set revision = revision where service = ? and connection_name = ?",
        values: [service, connectionName],
      },
      {
        sql: `update connection_retirements set generation = ? where service = ? and connection_name = ? and ${eligible} ${available}`,
        values: [
          generation,
          service,
          connectionName,
          ...eligibilityValues,
          ...(revokeOwner ? [service, connectionName] : []),
        ],
      },
      queueSaasConnections(`service = ? and connection_name = ? and ${retirement.sql}`, [
        service,
        connectionName,
        ...retirement.values,
      ]),
      ...(revokeOwner ? [this.grants.claimRevocation(service, connectionName, revokeOwner, retirement)] : []),
      {
        sql: `delete from connections where service = ? and connection_name = ? and ${retirement.sql} returning id`,
        values: [service, connectionName, ...retirement.values],
      },
      {
        sql: `update custom_mcp set sync_connection_id = null, revision = ? where service = ?
          and sync_connection_id is not null and not exists (select 1 from connections where id = custom_mcp.sync_connection_id)
          and ${retired}`,
        values: [crypto.randomUUID(), service, service, connectionName, ...retirement.values],
      },
      {
        sql: `delete from oauth_states where service = ? and connection_name = ? and ${retired}`,
        values: [service, connectionName, service, connectionName, ...retirement.values],
      },
      {
        sql: `update connection_requests set phase = 'completed', status = 'failed', error_code = 'connection_retired',
          error_message = 'The connection was disconnected during authorization.', value = null, updated_at = ?
          where kind = 'local' and service = ? and connection_name = ? and phase in ('pending', 'processing') and ${retired}`,
        values: [Date.now(), service, connectionName, service, connectionName, ...retirement.values],
      },
      {
        sql: `select id,revision,case when ${subscriptions} then 1 else 0 end as subscribed from connections where service = ? and connection_name = ?`,
        values: [service, connectionName],
      },
    ]);
    const current = results.at(-1)![0];
    if (
      target &&
      !results[revokeOwner ? 6 : 5]![0] &&
      (current?.id !== target.id || current?.revision !== target.revision)
    )
      throw new ConnectionError("connection_changed", "The connection changed before it could be disconnected.");
    if (current && revokeOwner && !current.subscribed) throw new GrantRefreshInProgress();
    if (current)
      throw new HttpRequestError(
        "connection_has_subscriptions",
        "Cancel or abandon remote Trigger subscriptions before disconnecting this connection.",
        409,
      );
  }
}

/** Another scope's row is never read, so it is indistinguishable from a missing one. */
function scopeWhere(
  sql: string,
  values: (string | number | null)[],
  within?: ScopeFilter,
): { sql: string; values: (string | number | null)[] } {
  return within
    ? { sql: `${sql} and scope is not distinct from ?`, values: [...values, within.scope ?? null] }
    : { sql, values };
}
