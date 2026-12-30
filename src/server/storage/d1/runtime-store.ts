import type { IMarketplaceStore } from "../../../marketplace/marketplace-service.ts";
import type { D1DatabaseBinding, D1PreparedStatementBinding } from "../../cloudflare/cloudflare-bindings.ts";
import type { ISecretCodec } from "../../secrets/secret-codec-core.ts";
import type { RequestTransaction } from "../connection-request-store.ts";
import type { RuntimeDatabase } from "../runtime-database.ts";
import type { RuntimeRow, SqlParam, SqlStatement, SqlStoreExecutor } from "../runtime-sql.ts";

import { PlainTextSecretCodec } from "../../secrets/secret-codec-core.ts";
import { ConnectionRequestStore } from "../connection-request-store.ts";
import { SqlConnectionStore } from "../connection-store.ts";
import { CustomMcpStore } from "../custom-mcp-store.ts";
import { SqlOAuthStateStore } from "../oauth-state-store.ts";
import { SqlProviderClientStore } from "../provider-client-store.ts";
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

interface D1RuntimeDatabaseOptions {
  runLimit?: number;
  secretCodec?: ISecretCodec;
}

function toD1Params(values: readonly SqlParam[]): Array<string | number | null> {
  return values.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value));
}

function bindD1(database: D1DatabaseBinding, sql: string, values?: readonly SqlParam[]): D1PreparedStatementBinding {
  const statement = database.prepare(sql);
  return values?.length ? statement.bind(...toD1Params(values)) : statement;
}

function createD1StoreExecutor(database: D1DatabaseBinding): SqlStoreExecutor {
  return {
    dialect: "d1",
    async all(sql: string, values?: readonly SqlParam[]): Promise<RuntimeRow[]> {
      return (await bindD1(database, sql, values).all<RuntimeRow>()).results;
    },
    async first(sql: string, values?: readonly SqlParam[]): Promise<RuntimeRow | undefined> {
      return (await bindD1(database, sql, values).first<RuntimeRow>()) ?? undefined;
    },
    async run(sql: string, values?: readonly SqlParam[]): Promise<number> {
      return (await bindD1(database, sql, values).run()).meta.changes ?? 0;
    },
    async batch(statements: readonly SqlStatement[]): Promise<RuntimeRow[][]> {
      const results = await database.batch(statements.map(({ sql, values }) => bindD1(database, sql, values)));
      return results.map((result) => result.results ?? []);
    },
  };
}

export class D1RuntimeDatabase implements RuntimeDatabase {
  readonly customMcpStore: CustomMcpStore;
  readonly saasProjectStore: SaasProjectStore;
  readonly connectionRequestStore: ConnectionRequestStore;
  readonly connectionStore: SqlConnectionStore;
  readonly triggerStore: SqlTriggerStore;
  readonly providerClients: SqlProviderClientStore;
  readonly oauthClientConfigStore: D1OAuthClientConfigStore;
  readonly oauthStateStore: SqlOAuthStateStore;
  readonly runtimeTokenStore: D1RuntimeTokenStore;
  readonly runtimePolicyStore: D1RuntimePolicyStore;
  readonly runLogStore: D1RunLogStore;
  readonly idempotencyStore: D1IdempotencyStore;
  readonly marketplaceStore: IMarketplaceStore;
  readonly oauthClientStore: D1OAuthClientStore;
  readonly oauthCodeStore: D1OAuthCodeStore;
  readonly oauthTokenStore: D1OAuthTokenStore;
  readonly oauthSigningKeyStore: D1OAuthSigningKeyStore;

  constructor(database: D1DatabaseBinding, options: D1RuntimeDatabaseOptions = {}) {
    const secretCodec = options.secretCodec ?? new PlainTextSecretCodec();
    const transaction: RequestTransaction = async (statements) => {
      const results = await database.batch(statements.map(({ sql, values }) => database.prepare(sql).bind(...values)));
      return results.map((result) => result.results ?? []);
    };
    this.customMcpStore = new CustomMcpStore({
      secretCodec: secretCodec,
      transaction,
      read: async (sql) => (await database.prepare(sql).all()).results ?? [],
    });
    this.connectionRequestStore = new ConnectionRequestStore(transaction, secretCodec);
    this.connectionStore = new SqlConnectionStore(transaction, secretCodec);
    this.triggerStore = new SqlTriggerStore(transaction, secretCodec);
    this.saasProjectStore = new SaasProjectStore(transaction, secretCodec);
    this.providerClients = new SqlProviderClientStore(transaction, secretCodec);
    this.oauthClientConfigStore = new D1OAuthClientConfigStore(database, secretCodec);
    this.oauthStateStore = new SqlOAuthStateStore(transaction, secretCodec);
    this.runtimeTokenStore = new D1RuntimeTokenStore(database);
    this.runtimePolicyStore = new D1RuntimePolicyStore(database);
    this.runLogStore = new D1RunLogStore(database, options.runLimit ?? DEFAULT_RUN_LIMIT);
    this.idempotencyStore = new D1IdempotencyStore(database, secretCodec);
    this.marketplaceStore = new SqlMarketplaceStore(createD1StoreExecutor(database));
    this.oauthClientStore = new D1OAuthClientStore(database);
    this.oauthCodeStore = new D1OAuthCodeStore(database);
    this.oauthTokenStore = new D1OAuthTokenStore(database);
    this.oauthSigningKeyStore = new D1OAuthSigningKeyStore(database);
  }
}

export class D1OAuthClientConfigStore extends SqlOAuthClientConfigStore {
  constructor(database: D1DatabaseBinding, secretCodec: ISecretCodec) {
    super(createD1StoreExecutor(database), secretCodec);
  }
}

export class D1RuntimeTokenStore extends SqlRuntimeTokenStore {
  constructor(database: D1DatabaseBinding) {
    super(createD1StoreExecutor(database));
  }
}

export class D1OAuthClientStore extends SqlOAuthClientStore {
  constructor(database: D1DatabaseBinding) {
    super(createD1StoreExecutor(database));
  }
}

export class D1OAuthCodeStore extends SqlOAuthCodeStore {
  constructor(database: D1DatabaseBinding) {
    super(createD1StoreExecutor(database));
  }
}

export class D1OAuthTokenStore extends SqlOAuthTokenStore {
  constructor(database: D1DatabaseBinding) {
    super(createD1StoreExecutor(database));
  }
}

export class D1OAuthSigningKeyStore extends SqlOAuthSigningKeyStore {
  constructor(database: D1DatabaseBinding) {
    super(createD1StoreExecutor(database));
  }
}

export class D1RuntimePolicyStore extends SqlRuntimePolicyStore {
  constructor(database: D1DatabaseBinding) {
    super(createD1StoreExecutor(database));
  }
}

export class D1IdempotencyStore extends SqlIdempotencyStore {
  constructor(database: D1DatabaseBinding, secretCodec: ISecretCodec) {
    super(createD1StoreExecutor(database), secretCodec);
  }
}

export class D1RunLogStore extends SqlRunLogStore {
  constructor(database: D1DatabaseBinding, limit: number) {
    super(createD1StoreExecutor(database), limit);
  }
}
