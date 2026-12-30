import type { IConnectionStore } from "../../../connection-store.ts";
import type { RuntimeLogger } from "../../../core/types.ts";
import type { IMarketplaceStore, StoredMarketplaceConfig } from "../../../marketplace/marketplace-service.ts";
import type { IOAuthClientConfigStore } from "../../../oauth/oauth-client-config-service.ts";
import type { ISecretCodec } from "../../secrets/secret-codec-core.ts";
import type { RequestTransaction } from "../connection-request-store.ts";
import type { IIdempotencyStore } from "../idempotency-store.ts";
import type { MigrationSource } from "../migration-source.ts";
import type {
  IOAuthClientStore,
  IOAuthCodeStore,
  IOAuthSigningKeyStore,
  IOAuthTokenStore,
} from "../oauth-as-stores.ts";
import type { RuntimeDatabase } from "../runtime-database.ts";
import type { IRuntimePolicyStore } from "../runtime-policy-store.ts";
import type { RuntimeRow, SqlParam, SqlStatement, SqlStoreExecutor } from "../runtime-sql.ts";
import type { IRunLogStore } from "../runtime-store.ts";
import type { IRuntimeTokenStore } from "../runtime-token-service.ts";
import type { PoolClient } from "pg";

import { Pool } from "pg";
import { PlainTextSecretCodec } from "../../secrets/secret-codec-core.ts";
import { ConnectionRequestStore } from "../connection-request-store.ts";
import { SqlConnectionStore } from "../connection-store.ts";
import { CustomMcpStore } from "../custom-mcp-store.ts";
import { SqlOAuthStateStore } from "../oauth-state-store.ts";
import { SqlProviderClientStore } from "../provider-client-store.ts";
import { parseJson, postgresParameters, readString } from "../runtime-sql.ts";
import { DEFAULT_RUN_LIMIT } from "../runtime-store.ts";
import { SaasProjectStore } from "../saas-project-store.ts";
import {
  SqlOAuthClientStore,
  SqlOAuthCodeStore,
  SqlOAuthSigningKeyStore,
  SqlOAuthTokenStore,
} from "../sql-oauth-stores.ts";
import {
  SqlIdempotencyStore,
  SqlMarketplaceStore,
  SqlOAuthClientConfigStore,
  SqlRunLogStore,
  SqlRuntimePolicyStore,
  SqlRuntimeTokenStore,
} from "../sql-runtime-stores.ts";
import { SqlTriggerStore } from "../trigger-store.ts";
import { assertPostgresSchemaReady } from "./migrations.ts";

interface PostgresRuntimeDatabaseOptions {
  logger?: RuntimeLogger;
  runLimit?: number;
  secretCodec?: ISecretCodec;
  poolMax?: number;
  connectionTimeoutMs?: number;
  migrations?: MigrationSource;
}

function createPostgresClientExecutor(client: Pick<Pool, "query">): SqlStoreExecutor {
  const queryParams = (values?: readonly SqlParam[]): SqlParam[] | undefined =>
    values?.length ? [...values] : undefined;
  return {
    dialect: "postgres",
    async all(sql: string, values?: readonly SqlParam[]): Promise<RuntimeRow[]> {
      return (await client.query<RuntimeRow>(postgresParameters(sql), queryParams(values))).rows;
    },
    async first(sql: string, values?: readonly SqlParam[]): Promise<RuntimeRow | undefined> {
      return (await client.query<RuntimeRow>(postgresParameters(sql), queryParams(values))).rows[0];
    },
    async run(sql: string, values?: readonly SqlParam[]): Promise<number> {
      return (await client.query(postgresParameters(sql), queryParams(values))).rowCount ?? 0;
    },
    async batch(statements: readonly SqlStatement[]): Promise<RuntimeRow[][]> {
      const results: RuntimeRow[][] = [];
      for (const { sql, values } of statements) {
        const result = await client.query<RuntimeRow>(postgresParameters(sql), queryParams(values));
        results.push(result.rows);
      }
      return results;
    },
  };
}

function createPostgresStoreExecutor(pool: Pool): SqlStoreExecutor {
  const base = createPostgresClientExecutor(pool);
  return {
    ...base,
    batch(statements: readonly SqlStatement[]): Promise<RuntimeRow[][]> {
      return runInTransaction(pool, (client) => createPostgresClientExecutor(client).batch(statements));
    },
    transaction<T>(work: (executor: SqlStoreExecutor) => Promise<T>): Promise<T> {
      return runInTransaction(pool, (client) => work(createPostgresClientExecutor(client)));
    },
  };
}

export class PostgresRuntimeDatabase implements RuntimeDatabase {
  readonly customMcpStore: CustomMcpStore;
  readonly saasProjectStore: SaasProjectStore;
  readonly connectionRequestStore: ConnectionRequestStore;
  readonly connectionStore: IConnectionStore;
  readonly triggerStore: SqlTriggerStore;
  readonly providerClients: SqlProviderClientStore;
  readonly oauthClientConfigStore: IOAuthClientConfigStore;
  readonly oauthStateStore: SqlOAuthStateStore;
  readonly runtimeTokenStore: IRuntimeTokenStore;
  readonly runtimePolicyStore: IRuntimePolicyStore;
  readonly runLogStore: IRunLogStore;
  readonly idempotencyStore: IIdempotencyStore;
  readonly marketplaceStore: IMarketplaceStore;
  readonly oauthClientStore: IOAuthClientStore;
  readonly oauthCodeStore: IOAuthCodeStore;
  readonly oauthTokenStore: IOAuthTokenStore;
  readonly oauthSigningKeyStore: IOAuthSigningKeyStore;

  private readonly pool: Pool;
  private readonly secretCodec: ISecretCodec;

  private constructor(pool: Pool, options: PostgresRuntimeDatabaseOptions) {
    this.pool = pool;
    this.secretCodec = options.secretCodec ?? new PlainTextSecretCodec();
    const transaction: RequestTransaction = (statements) =>
      runInTransaction(pool, async (client) => {
        // Serialize request transitions across processes, including first requests with no row to lock.
        await client.query("select pg_advisory_xact_lock(1326382671, 2)");
        const results: Record<string, unknown>[][] = [];
        for (const { sql, values } of statements) {
          const result = await client.query(postgresParameters(sql), values);
          results.push(result.rows);
        }
        return results;
      });
    this.customMcpStore = new CustomMcpStore({
      secretCodec: this.secretCodec,
      transaction,
      read: async (sql) => (await pool.query(sql)).rows,
    });
    const sql = createPostgresStoreExecutor(pool);
    this.connectionRequestStore = new ConnectionRequestStore(transaction, this.secretCodec);
    this.connectionStore = new SqlConnectionStore(transaction, this.secretCodec, true);
    this.triggerStore = new SqlTriggerStore(transaction, this.secretCodec);
    this.saasProjectStore = new SaasProjectStore(transaction, this.secretCodec);
    this.providerClients = new SqlProviderClientStore(transaction, this.secretCodec);
    this.oauthClientConfigStore = new SqlOAuthClientConfigStore(sql, this.secretCodec);
    this.oauthStateStore = new SqlOAuthStateStore(transaction, this.secretCodec);
    this.runtimeTokenStore = new SqlRuntimeTokenStore(sql);
    this.runtimePolicyStore = new SqlRuntimePolicyStore(sql);
    this.runLogStore = new SqlRunLogStore(sql, options.runLimit ?? DEFAULT_RUN_LIMIT);
    this.idempotencyStore = new SqlIdempotencyStore(sql, this.secretCodec);
    this.marketplaceStore = new SqlMarketplaceStore(sql);
    this.oauthClientStore = new SqlOAuthClientStore(sql);
    this.oauthCodeStore = new SqlOAuthCodeStore(sql);
    this.oauthTokenStore = new SqlOAuthTokenStore(sql);
    this.oauthSigningKeyStore = new SqlOAuthSigningKeyStore(sql);
  }

  static async open(
    connectionString: string,
    options: PostgresRuntimeDatabaseOptions = {},
  ): Promise<PostgresRuntimeDatabase> {
    const pool = new Pool({
      application_name: "open-connector",
      connectionString,
      connectionTimeoutMillis: options.connectionTimeoutMs ?? 10_000,
      max: options.poolMax ?? 10,
    });
    pool.on("error", (error) => {
      options.logger?.error({ err: error }, "postgres idle client error");
    });

    try {
      await assertPostgresSchemaReady(pool, options.migrations);
      return new PostgresRuntimeDatabase(pool, options);
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async resetRuntimeData(): Promise<void> {
    await runInTransaction(this.pool, async (client) => {
      await client.query("select pg_advisory_xact_lock(1326382671, 2)");
      await client.query("update connection_retirements set generation = $1", [crypto.randomUUID()]);
      await client.query(`
        delete from oauth_sources;
        delete from saas_cleanup;
        delete from managed_project;
        delete from trigger_source_applications;
        delete from trigger_subscriptions;
      delete from connections;
      delete from provider_oauth_grants;
        delete from oauth_client_configs;
      delete from provider_oauth_clients;
        delete from oauth_states;
        delete from connection_requests;
        delete from runtime_tokens;
        delete from runtime_policy;
        delete from runs;
        delete from idempotency_records;
        delete from custom_mcp;
      delete from marketplace_config;
        delete from provider_preferences;
      `);
    });
  }

  async rotateSecretCodec(nextSecretCodec: ISecretCodec): Promise<void> {
    await runInTransaction(this.pool, async (client) => {
      await client.query("select pg_advisory_xact_lock(1326382671, 2)");
      await client.query(
        "lock table connections, provider_oauth_clients, provider_oauth_grants, oauth_client_configs, oauth_states, connection_requests, idempotency_records, managed_project, oauth_sources, saas_cleanup, instance_identity, trigger_subscriptions, trigger_source_applications in access exclusive mode",
      );

      const project = await client.query<RuntimeRow>("select value from managed_project where id = 1");
      if (project.rows.length && !nextSecretCodec.encrypted)
        throw new Error("SaaS project configuration requires encrypted storage.");
      for (const row of project.rows) {
        const value = await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value")));
        await client.query("update managed_project set value = $1 where id = 1", [value]);
      }
      const candidates = await client.query<RuntimeRow>(
        "select id, candidate_value from connection_requests where candidate_value is not null",
      );
      for (const row of candidates.rows) {
        const value = await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "candidate_value")));
        await client.query("update connection_requests set candidate_value = $1 where id = $2", [
          value,
          readString(row, "id"),
        ]);
      }
      const returnUris = await client.query<RuntimeRow>(
        "select id, return_uri from connection_requests where return_uri is not null",
      );
      for (const row of returnUris.rows) {
        const value = await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "return_uri")));
        await client.query("update connection_requests set return_uri = $1 where id = $2", [
          value,
          readString(row, "id"),
        ]);
      }
      const apps = await client.query<RuntimeRow>("select id,value from provider_oauth_clients");
      for (const row of apps.rows)
        await client.query("update provider_oauth_clients set value=$1 where id=$2", [
          await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          readString(row, "id"),
        ]);
      const grants = await client.query<RuntimeRow>(
        "select id,value from provider_oauth_grants where value is not null",
      );
      for (const row of grants.rows)
        await client.query("update provider_oauth_grants set value = $1 where id = $2", [
          await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          readString(row, "id"),
        ]);
      const triggerRows = await client.query<RuntimeRow>("select id, value from trigger_subscriptions");
      for (const row of triggerRows.rows)
        await client.query("update trigger_subscriptions set value = $1 where id = $2", [
          await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          readString(row, "id"),
        ]);
      const sourceRows = await client.query<RuntimeRow>("select id, value from trigger_source_applications");
      for (const row of sourceRows.rows)
        await client.query("update trigger_source_applications set value = $1 where id = $2", [
          await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          readString(row, "id"),
        ]);
      const connectionRows = await client.query<RuntimeRow>("select service, connection_name, value from connections");
      const connections = await Promise.all(
        connectionRows.rows.map(async (row) => ({
          service: readString(row, "service"),
          connectionName: readString(row, "connection_name"),
          value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
        })),
      );
      for (const connection of connections) {
        await client.query("update connections set value = $1 where service = $2 and connection_name = $3", [
          connection.value,
          connection.service,
          connection.connectionName,
        ]);
      }

      const configRows = await client.query<RuntimeRow>("select service, value from oauth_client_configs");
      const configs = await Promise.all(
        configRows.rows.map(async (row) => ({
          service: readString(row, "service"),
          value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
        })),
      );
      for (const config of configs) {
        await client.query("update oauth_client_configs set value = $1 where service = $2", [
          config.value,
          config.service,
        ]);
      }

      const requestRows = await client.query<RuntimeRow>(
        "select id, value from connection_requests where value is not null",
      );
      for (const row of requestRows.rows) {
        const value = await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value")));
        await client.query("update connection_requests set value = $1 where id = $2", [value, readString(row, "id")]);
      }
      const stateRows = await client.query<RuntimeRow>("select state, value from oauth_states");
      const states = await Promise.all(
        stateRows.rows.map(async (row) => ({
          state: readString(row, "state"),
          value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
        })),
      );
      for (const state of states) {
        await client.query("update oauth_states set value = $1 where state = $2", [state.value, state.state]);
      }

      const responseRows = await client.query<RuntimeRow>(
        "select key_hash, response_value from idempotency_records where response_value is not null",
      );
      const responses = await Promise.all(
        responseRows.rows.map(async (row) => ({
          keyHash: readString(row, "key_hash"),
          value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "response_value"))),
        })),
      );
      for (const response of responses) {
        await client.query("update idempotency_records set response_value = $1 where key_hash = $2", [
          response.value,
          response.keyHash,
        ]);
      }

      const marketplaceRows = await client.query<RuntimeRow>("select value from marketplace_config where id = 1");
      const marketplaceRow = marketplaceRows.rows[0];
      if (marketplaceRow) {
        const config = parseJson<StoredMarketplaceConfig>(readString(marketplaceRow, "value"));
        config.apiKeyEncrypted = await nextSecretCodec.encode(await this.secretCodec.decode(config.apiKeyEncrypted));
        await client.query("update marketplace_config set value = $1 where id = 1", [JSON.stringify(config)]);
      }
    });
  }
}

async function runInTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
