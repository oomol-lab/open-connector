import type { RuntimeLogger } from "../../../core/types.ts";
import type { ISecretCodec } from "../../secrets/secret-codec-core.ts";
import type { RequestTransaction } from "../connection-request-store.ts";
import type { MigrationSource } from "../migration-source.ts";
import type { RuntimeDatabase } from "../runtime-database.ts";
import type { RuntimeRow, SqlParam, SqlStatement, SqlStoreExecutor } from "../runtime-sql.ts";
import type { SQLInputValue, StatementSync } from "node:sqlite";

import { DatabaseSync } from "node:sqlite";
import { PlainTextSecretCodec } from "../../secrets/secret-codec-core.ts";
import { ConnectionRequestStore } from "../connection-request-store.ts";
import { SqlConnectionStore } from "../connection-store.ts";
import { CustomMcpStore } from "../custom-mcp-store.ts";
import { defaultMigrationSource } from "../migration-source.ts";
import { SqlOAuthStateStore } from "../oauth-state-store.ts";
import { SqlProviderClientStore } from "../provider-client-store.ts";
import { readString } from "../runtime-sql.ts";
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

type SecretJsonTable = "oauth_client_configs";

interface SqliteRuntimeDatabaseOptions {
  logger?: RuntimeLogger;
  runLimit?: number;
  secretCodec?: ISecretCodec;
  migrations?: MigrationSource;
}

interface RotatedConnectionSecret {
  service: string;
  connectionName: string;
  value: string;
}

interface RotatedServiceSecret {
  service: string;
  value: string;
}

interface RotatedIdempotencySecret {
  keyHash: string;
  value: string;
}

interface RotatedStateSecret {
  state: string;
  value: string;
}

/**
 * Shared SQLite connection for local runtime state.
 */
export class SqliteRuntimeDatabase implements RuntimeDatabase {
  readonly customMcpStore: CustomMcpStore;
  readonly saasProjectStore: SaasProjectStore;
  readonly connectionRequestStore: ConnectionRequestStore;
  readonly connectionStore: SqlConnectionStore;
  readonly triggerStore: SqlTriggerStore;
  readonly providerClients: SqlProviderClientStore;
  readonly oauthClientConfigStore: SqliteOAuthClientConfigStore;
  readonly oauthStateStore: SqlOAuthStateStore;
  readonly runtimeTokenStore: SqliteRuntimeTokenStore;
  readonly runtimePolicyStore: SqliteRuntimePolicyStore;
  readonly runLogStore: SqliteRunLogStore;
  readonly idempotencyStore: SqliteIdempotencyStore;
  readonly marketplaceStore: SqliteMarketplaceStore;
  readonly oauthClientStore: SqliteOAuthClientStore;
  readonly oauthCodeStore: SqliteOAuthCodeStore;
  readonly oauthTokenStore: SqliteOAuthTokenStore;
  readonly oauthSigningKeyStore: SqliteOAuthSigningKeyStore;

  private readonly database: DatabaseSync;
  private readonly secretCodec: ISecretCodec;

  constructor(filename: string, options: SqliteRuntimeDatabaseOptions = {}) {
    this.database = new DatabaseSync(filename);
    this.secretCodec = options.secretCodec ?? new PlainTextSecretCodec();
    this.initialize(options.migrations ?? defaultMigrationSource, options.logger);
    const transaction: RequestTransaction = async (statements) =>
      runInTransaction(this.database, () =>
        statements.map(({ sql, values }) => this.database.prepare(sql).all(...values)),
      );
    this.customMcpStore = new CustomMcpStore({
      secretCodec: this.secretCodec,
      transaction,
      read: async (sql) => this.database.prepare(sql).all(),
    });
    this.connectionRequestStore = new ConnectionRequestStore(transaction, this.secretCodec);
    this.connectionStore = new SqlConnectionStore(transaction, this.secretCodec);
    this.triggerStore = new SqlTriggerStore(transaction, this.secretCodec);
    this.saasProjectStore = new SaasProjectStore(transaction, this.secretCodec);
    this.providerClients = new SqlProviderClientStore(transaction, this.secretCodec);
    this.oauthClientConfigStore = new SqliteOAuthClientConfigStore(this.database, this.secretCodec);
    this.oauthStateStore = new SqlOAuthStateStore(transaction, this.secretCodec);
    this.runtimeTokenStore = new SqliteRuntimeTokenStore(this.database);
    this.runtimePolicyStore = new SqliteRuntimePolicyStore(this.database);
    this.runLogStore = new SqliteRunLogStore(this.database, options.runLimit ?? DEFAULT_RUN_LIMIT);
    this.idempotencyStore = new SqliteIdempotencyStore(this.database, this.secretCodec);
    this.marketplaceStore = new SqliteMarketplaceStore(this.database);
    this.oauthClientStore = new SqliteOAuthClientStore(this.database);
    this.oauthCodeStore = new SqliteOAuthCodeStore(this.database);
    this.oauthTokenStore = new SqliteOAuthTokenStore(this.database);
    this.oauthSigningKeyStore = new SqliteOAuthSigningKeyStore(this.database);
  }

  close(): void {
    this.database.close();
  }

  async rotateSecretCodec(nextSecretCodec: ISecretCodec): Promise<void> {
    this.database.exec("begin immediate");
    try {
      const project = this.database.prepare("select value from managed_project where id = 1").get();
      if (project && !nextSecretCodec.encrypted)
        throw new Error("SaaS project configuration requires encrypted storage.");
      const projectValue = project
        ? await nextSecretCodec.encode(await this.secretCodec.decode(readString(project, "value")))
        : undefined;
      const candidates = await Promise.all(
        this.database
          .prepare("select id, candidate_value from connection_requests where candidate_value is not null")
          .all()
          .map(async (row) => ({
            id: readString(row, "id"),
            value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "candidate_value"))),
          })),
      );
      const returnUris = await Promise.all(
        this.database
          .prepare("select id, return_uri from connection_requests where return_uri is not null")
          .all()
          .map(async (row) => ({
            id: readString(row, "id"),
            value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "return_uri"))),
          })),
      );
      for (const row of this.database.prepare("select id,value from provider_oauth_clients").all()) {
        const value = await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value")));
        this.database.prepare("update provider_oauth_clients set value=? where id=?").run(value, readString(row, "id"));
      }
      for (const row of this.database
        .prepare("select id,value from provider_oauth_grants where value is not null")
        .all()) {
        const value = await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value")));
        this.database
          .prepare("update provider_oauth_grants set value = ? where id = ?")
          .run(value, readString(row, "id"));
      }
      const triggerSecrets = await Promise.all(
        this.database
          .prepare("select id, value from trigger_subscriptions")
          .all()
          .map(async (row) => ({
            id: readString(row, "id"),
            value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          })),
      );
      const sourceSecrets = await Promise.all(
        this.database
          .prepare("select id, value from trigger_source_applications")
          .all()
          .map(async (row) => ({
            id: readString(row, "id"),
            value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          })),
      );
      const connections = await readRotatedConnectionSecrets(this.database, this.secretCodec, nextSecretCodec);
      const oauthConfigs = await readRotatedServiceSecrets(
        this.database,
        this.secretCodec,
        nextSecretCodec,
        "oauth_client_configs",
      );
      const requestSecrets = await Promise.all(
        this.database
          .prepare("select id, value from connection_requests where value is not null")
          .all()
          .map(async (row) => ({
            id: readString(row, "id"),
            value: await nextSecretCodec.encode(await this.secretCodec.decode(readString(row, "value"))),
          })),
      );
      const oauthStates = await readRotatedStateSecrets(this.database, this.secretCodec, nextSecretCodec);
      const idempotencyResponses = await readRotatedIdempotencySecrets(
        this.database,
        this.secretCodec,
        nextSecretCodec,
      );
      const marketplaceConfig = await this.marketplaceStore.getConfig();
      const rotatedMarketplaceConfig = marketplaceConfig
        ? {
            ...marketplaceConfig,
            apiKeyEncrypted: await nextSecretCodec.encode(
              await this.secretCodec.decode(marketplaceConfig.apiKeyEncrypted),
            ),
          }
        : undefined;
      if (projectValue) this.database.prepare("update managed_project set value = ? where id = 1").run(projectValue);
      for (const candidate of candidates)
        this.database
          .prepare("update connection_requests set candidate_value = ? where id = ?")
          .run(candidate.value, candidate.id);
      for (const uri of returnUris)
        this.database.prepare("update connection_requests set return_uri = ? where id = ?").run(uri.value, uri.id);
      for (const record of triggerSecrets)
        this.database.prepare("update trigger_subscriptions set value = ? where id = ?").run(record.value, record.id);
      for (const record of sourceSecrets)
        this.database
          .prepare("update trigger_source_applications set value = ? where id = ?")
          .run(record.value, record.id);
      writeRotatedConnectionSecrets(this.database, connections);
      writeRotatedServiceSecrets(this.database, "oauth_client_configs", oauthConfigs);
      writeRotatedStateSecrets(this.database, oauthStates);
      for (const request of requestSecrets)
        this.database
          .prepare("update connection_requests set value = ? where id = ? and value is not null")
          .run(request.value, request.id);
      writeRotatedIdempotencySecrets(this.database, idempotencyResponses);
      if (rotatedMarketplaceConfig) {
        this.database
          .prepare("update marketplace_config set value = ? where id = 1")
          .run(JSON.stringify(rotatedMarketplaceConfig));
      }
      this.database.exec("commit");
    } catch (error) {
      this.database.exec("rollback");
      throw error;
    }
  }

  resetRuntimeData(): void {
    runInTransaction(this.database, () => {
      this.database.prepare("update connection_retirements set generation = ?").run(crypto.randomUUID());
      this.database.exec(`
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

  private initialize(migrations: MigrationSource, logger?: RuntimeLogger): void {
    this.database.exec("pragma journal_mode = wal;");
    runSqliteMigrations(this.database, migrations, logger);
  }
}

const sqliteExecutors = new WeakMap<DatabaseSync, SqlStoreExecutor>();

function toSqliteParams(values?: readonly SqlParam[]): SQLInputValue[] {
  if (!values?.length) {
    return [];
  }
  return values.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value));
}

function getSqliteStoreExecutor(database: DatabaseSync): SqlStoreExecutor {
  const existing = sqliteExecutors.get(database);
  if (existing) {
    return existing;
  }

  // Cache fixed-SQL prepared statements (matching prior StatementSync reuse on token hot paths)
  // with bounded LRU eviction so dynamic filter queries cannot lock out hot queries.
  const maxCachedStatements = 64;
  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string): StatementSync => {
    const cached = statements.get(sql);
    if (cached) {
      if (statements.size >= maxCachedStatements) {
        statements.delete(sql);
        statements.set(sql, cached);
      }
      return cached;
    }
    const statement = database.prepare(sql);
    if (statements.size >= maxCachedStatements) {
      const oldest = statements.keys().next().value;
      if (oldest !== undefined) {
        statements.delete(oldest);
      }
    }
    statements.set(sql, statement);
    return statement;
  };

  const executor: SqlStoreExecutor = {
    dialect: "sqlite",
    async all(sql: string, values?: readonly SqlParam[]): Promise<RuntimeRow[]> {
      return prepare(sql).all(...toSqliteParams(values));
    },
    async first(sql: string, values?: readonly SqlParam[]): Promise<RuntimeRow | undefined> {
      return prepare(sql).get(...toSqliteParams(values));
    },
    async run(sql: string, values?: readonly SqlParam[]): Promise<number> {
      return Number(prepare(sql).run(...toSqliteParams(values)).changes);
    },
    async batch(statementsToRun: readonly SqlStatement[]): Promise<RuntimeRow[][]> {
      return runInTransaction(database, () =>
        statementsToRun.map(({ sql, values }) => prepare(sql).all(...toSqliteParams(values))),
      );
    },
  };

  sqliteExecutors.set(database, executor);
  return executor;
}

export class SqliteMarketplaceStore extends SqlMarketplaceStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteOAuthClientConfigStore extends SqlOAuthClientConfigStore {
  constructor(database: DatabaseSync, secretCodec: ISecretCodec) {
    super(getSqliteStoreExecutor(database), secretCodec);
  }
}

export class SqliteRuntimeTokenStore extends SqlRuntimeTokenStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteOAuthClientStore extends SqlOAuthClientStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteOAuthCodeStore extends SqlOAuthCodeStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteOAuthTokenStore extends SqlOAuthTokenStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteOAuthSigningKeyStore extends SqlOAuthSigningKeyStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteRuntimePolicyStore extends SqlRuntimePolicyStore {
  constructor(database: DatabaseSync) {
    super(getSqliteStoreExecutor(database));
  }
}

export class SqliteIdempotencyStore extends SqlIdempotencyStore {
  constructor(database: DatabaseSync, secretCodec: ISecretCodec) {
    super(getSqliteStoreExecutor(database), secretCodec);
  }
}

export class SqliteRunLogStore extends SqlRunLogStore {
  constructor(database: DatabaseSync, limit: number) {
    super(getSqliteStoreExecutor(database), limit);
  }
}

function runSqliteMigrations(database: DatabaseSync, migrations: MigrationSource, logger?: RuntimeLogger): void {
  const startedAt = Date.now();
  database.exec(`
    create table if not exists runtime_migrations (
      name text primary key,
      applied_at text not null
    );
  `);
  const applied = new Set(
    database
      .prepare("select name from runtime_migrations")
      .all()
      .map((row) => readString(row, "name")),
  );
  const migrationFiles = migrations.readMigrations("sqlite");
  let newlyAppliedCount = 0;

  for (const migration of migrationFiles) {
    if (applied.has(migration.name)) {
      continue;
    }

    const migrationStartedAt = Date.now();
    logger?.info({ migration: migration.name }, "sqlite migration started");
    try {
      runInTransaction(database, () => {
        database.exec(migration.sql);
        database
          .prepare("insert into runtime_migrations (name, applied_at) values (?, ?)")
          .run(migration.name, new Date().toISOString());
      });
    } catch (error) {
      logger?.error(
        { migration: migration.name, durationMs: Date.now() - migrationStartedAt, err: error },
        "sqlite migration failed",
      );
      throw error;
    }
    applied.add(migration.name);
    newlyAppliedCount += 1;
    logger?.info(
      { migration: migration.name, durationMs: Date.now() - migrationStartedAt },
      "sqlite migration completed",
    );
  }

  logger?.info(
    {
      migrationCount: migrationFiles.length,
      appliedCount: migrationFiles.filter((migration) => applied.has(migration.name)).length,
      newlyAppliedCount,
      durationMs: Date.now() - startedAt,
    },
    "sqlite migrations ready",
  );
}

async function readRotatedConnectionSecrets(
  database: DatabaseSync,
  currentCodec: ISecretCodec,
  nextCodec: ISecretCodec,
): Promise<RotatedConnectionSecret[]> {
  const rows = database.prepare("select service, connection_name, value from connections").all();
  return await Promise.all(
    rows.map(async (row) => ({
      service: readString(row, "service"),
      connectionName: readString(row, "connection_name"),
      value: await nextCodec.encode(await currentCodec.decode(readString(row, "value"))),
    })),
  );
}

function writeRotatedConnectionSecrets(database: DatabaseSync, connections: RotatedConnectionSecret[]): void {
  const statement = database.prepare("update connections set value = ? where service = ? and connection_name = ?");
  for (const connection of connections) {
    statement.run(connection.value, connection.service, connection.connectionName);
  }
}

async function readRotatedServiceSecrets(
  database: DatabaseSync,
  currentCodec: ISecretCodec,
  nextCodec: ISecretCodec,
  table: SecretJsonTable,
): Promise<RotatedServiceSecret[]> {
  const rows = database.prepare(`select service, value from ${table}`).all();
  return await Promise.all(
    rows.map(async (row) => ({
      service: readString(row, "service"),
      value: await nextCodec.encode(await currentCodec.decode(readString(row, "value"))),
    })),
  );
}

function writeRotatedServiceSecrets(
  database: DatabaseSync,
  table: SecretJsonTable,
  services: RotatedServiceSecret[],
): void {
  const statement = database.prepare(`update ${table} set value = ? where service = ?`);
  for (const service of services) {
    statement.run(service.value, service.service);
  }
}

async function readRotatedStateSecrets(
  database: DatabaseSync,
  currentCodec: ISecretCodec,
  nextCodec: ISecretCodec,
): Promise<RotatedStateSecret[]> {
  const rows = database.prepare("select state, value from oauth_states").all();
  return await Promise.all(
    rows.map(async (row) => ({
      state: readString(row, "state"),
      value: await nextCodec.encode(await currentCodec.decode(readString(row, "value"))),
    })),
  );
}

function writeRotatedStateSecrets(database: DatabaseSync, states: RotatedStateSecret[]): void {
  const statement = database.prepare("update oauth_states set value = ? where state = ?");
  for (const state of states) {
    statement.run(state.value, state.state);
  }
}

async function readRotatedIdempotencySecrets(
  database: DatabaseSync,
  currentCodec: ISecretCodec,
  nextCodec: ISecretCodec,
): Promise<RotatedIdempotencySecret[]> {
  const rows = database
    .prepare("select key_hash, response_value from idempotency_records where response_value is not null")
    .all();
  return await Promise.all(
    rows.map(async (row) => ({
      keyHash: readString(row, "key_hash"),
      value: await nextCodec.encode(await currentCodec.decode(readString(row, "response_value"))),
    })),
  );
}

function writeRotatedIdempotencySecrets(database: DatabaseSync, responses: RotatedIdempotencySecret[]): void {
  const statement = database.prepare("update idempotency_records set response_value = ? where key_hash = ?");
  for (const response of responses) {
    statement.run(response.value, response.keyHash);
  }
}

function runInTransaction<T>(database: DatabaseSync, work: () => T): T {
  database.exec("begin immediate");
  try {
    const result = work();
    database.exec("commit");
    return result;
  } catch (error) {
    database.exec("rollback");
    throw error;
  }
}
