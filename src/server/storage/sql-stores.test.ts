import type { RuntimeRow, SqlParam, SqlStatement, SqlStoreExecutor } from "./runtime-sql.ts";

import { describe, expect, it } from "vitest";
import { PlainTextSecretCodec } from "../secrets/secret-codec-core.ts";
import { postgresParameters } from "./runtime-sql.ts";
import {
  SqlOAuthClientStore,
  SqlOAuthCodeStore,
  SqlOAuthSigningKeyStore,
  SqlOAuthTokenStore,
} from "./sql-oauth-stores.ts";
import {
  SqlIdempotencyStore,
  SqlMarketplaceStore,
  SqlOAuthClientConfigStore,
  SqlRunLogStore,
  SqlRuntimePolicyStore,
  SqlRuntimeTokenStore,
} from "./sql-runtime-stores.ts";
import { SqliteRuntimeDatabase } from "./sqlite/runtime-store.ts";

interface RecordedQuery {
  kind: "all" | "first" | "run" | "batch" | "tx";
  sql: string;
  values: readonly SqlParam[];
}

function createRecordingPostgresExecutor(handlers?: {
  all?: (sql: string, values: readonly SqlParam[]) => RuntimeRow[];
  first?: (sql: string, values: readonly SqlParam[]) => RuntimeRow | undefined;
  run?: (sql: string, values: readonly SqlParam[]) => number;
  batch?: (statements: readonly { sql: string; values: readonly SqlParam[] }[]) => RuntimeRow[][];
}): { executor: SqlStoreExecutor; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const makeExecutor = (inTx: boolean): SqlStoreExecutor => {
    const kindPrefix = inTx ? "tx" : undefined;
    return {
      dialect: "postgres",
      async all(sql: string, values: readonly SqlParam[] = []): Promise<RuntimeRow[]> {
        const pgSql = postgresParameters(sql);
        queries.push({ kind: kindPrefix ?? "all", sql: pgSql, values });
        return handlers?.all?.(pgSql, values) ?? [];
      },
      async first(sql: string, values: readonly SqlParam[] = []): Promise<RuntimeRow | undefined> {
        const pgSql = postgresParameters(sql);
        queries.push({ kind: kindPrefix ?? "first", sql: pgSql, values });
        return handlers?.first?.(pgSql, values);
      },
      async run(sql: string, values: readonly SqlParam[] = []): Promise<number> {
        const pgSql = postgresParameters(sql);
        queries.push({ kind: kindPrefix ?? "run", sql: pgSql, values });
        return handlers?.run?.(pgSql, values) ?? 1;
      },
      async batch(statements: readonly SqlStatement[]): Promise<RuntimeRow[][]> {
        const translated = statements.map(({ sql, values = [] }) => ({
          sql: postgresParameters(sql),
          values,
        }));
        for (const statement of translated) {
          queries.push({ kind: "batch", sql: statement.sql, values: statement.values });
        }
        return handlers?.batch?.(translated) ?? translated.map(() => []);
      },
      async transaction<T>(work: (tx: SqlStoreExecutor) => Promise<T>): Promise<T> {
        return work(makeExecutor(true));
      },
    };
  };

  return { executor: makeExecutor(false), queries };
}

describe("shared SQL stores PostgreSQL dialect parity", () => {
  it("rewrites positional placeholders sequentially", () => {
    expect(postgresParameters("select * from t where a = ? and b = ? or c = ?")).toBe(
      "select * from t where a = $1 and b = $2 or c = $3",
    );
  });

  it("binds and decodes native booleans in SqlMarketplaceStore for PostgreSQL", async () => {
    const { executor, queries } = createRecordingPostgresExecutor({
      all: () => [
        {
          service: "github",
          enabled: true,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        },
        {
          service: "slack",
          enabled: false,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const store = new SqlMarketplaceStore(executor);

    await store.setProviderPreference({
      service: "github",
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(queries[0]?.sql).toContain("values ($1, $2, $3, $4)");
    expect(queries[0]?.values).toEqual(["github", true, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
    await expect(store.listProviderPreferences()).resolves.toEqual([
      {
        service: "github",
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        service: "slack",
        enabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });

  it("uses PostgreSQL OFFSET retention syntax and $n filter bindings in SqlRunLogStore", async () => {
    const { executor, queries } = createRecordingPostgresExecutor();
    const store = new SqlRunLogStore(executor, 25);

    const write = await store.add({
      id: "run-1",
      service: "github",
      actionId: "github.list_repos",
      caller: "mcp",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:00:01.000Z",
      ok: true,
      durationMs: 1000,
    });

    expect(write).toEqual({ retentionApplied: true });
    expect(queries[0]?.sql).toContain("values ($1, $2, $3, $4, $5, $6, $7, $8, $9)");
    expect(queries[1]?.sql).toContain("offset $1");
    expect(queries[1]?.sql).not.toContain("limit -1");
    expect(queries[1]?.values).toEqual([25]);

    await store.list({ service: "github", ok: true, scope: "tenant-a", limit: 10 });
    expect(queries[2]?.sql).toContain("where service = $1 and ok = $2 and scope = $3");
    expect(queries[2]?.sql).toContain("limit $4");
    expect(queries[2]?.values).toEqual(["github", 1, "tenant-a", 11]);
  });

  it("rotates OAuth refresh tokens inside an interactive transaction when supported", async () => {
    const { executor, queries } = createRecordingPostgresExecutor({
      first: () => ({
        token_hash: "old-access",
        refresh_token_hash: "old-refresh",
        client_id: "client-1",
        runtime_token_id: "rt-1",
        scope: "read",
        resource: null,
        issued_at: "2026-01-01T00:00:00.000Z",
        expires_at: "2000000000000",
        refresh_expires_at: "2000000000000",
        revoked_at: null,
        refresh_consumed_at: "1900000000000",
      }),
    });
    const store = new SqlOAuthTokenStore(executor);

    const rotated = await store.rotateRefreshToken("old-refresh", {
      tokenHash: "new-access",
      refreshTokenHash: "new-refresh",
      clientId: "client-1",
      runtimeTokenId: "rt-1",
      scope: "read",
      issuedAt: "2026-01-02T00:00:00.000Z",
      expiresAt: 2_000_000_000_000,
      refreshExpiresAt: 2_000_000_000_000,
    });

    expect(rotated?.tokenHash).toBe("old-access");
    expect(rotated?.refreshConsumedAt).toBe(1_900_000_000_000);
    expect(queries.map((query) => query.kind)).toEqual(["tx", "tx"]);
    expect(queries[0]?.sql).toContain("set refresh_consumed_at = $1");
    expect(queries[0]?.sql).toContain("where refresh_token_hash = $2");
    expect(queries[0]?.sql).toContain("refresh_expires_at > $3");
    expect(queries[1]?.sql).toContain("values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)");
  });

  it("skips successor insert when rotateRefreshToken finds no redeemable row", async () => {
    const { executor, queries } = createRecordingPostgresExecutor({ first: () => undefined });
    const store = new SqlOAuthTokenStore(executor);

    const rotated = await store.rotateRefreshToken("missing-refresh", {
      tokenHash: "new-access",
      clientId: "client-1",
      runtimeTokenId: "rt-1",
      scope: "read",
      issuedAt: "2026-01-02T00:00:00.000Z",
      expiresAt: 2_000_000_000_000,
    });

    expect(rotated).toBeUndefined();
    expect(queries).toHaveLength(1);
  });

  it("uses PostgreSQL $n parameters across idempotency, token, policy, and OAuth stores", async () => {
    const codec = new PlainTextSecretCodec();
    const { executor, queries } = createRecordingPostgresExecutor({
      batch: () => [[], [{ claim_id: "claim-1" }], []],
    });

    const idempotency = new SqlIdempotencyStore(executor, codec);
    await expect(
      idempotency.claim({
        keyHash: "key-1",
        claimId: "claim-1",
        requestHash: "req-1",
        now: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-01-02T00:00:00.000Z",
      }),
    ).resolves.toEqual({ kind: "acquired" });

    expect(queries[0]?.sql).toBe("delete from idempotency_records where expires_at <= $1");
    expect(queries[1]?.sql).toContain("values ($1, $2, $3, 'in_progress', null, $4, $5)");
    expect(queries[2]?.sql).toBe(
      "select request_hash, state, response_value from idempotency_records where key_hash = $1",
    );

    const clientConfigs = new SqlOAuthClientConfigStore(executor, codec);
    await clientConfigs.delete("github");
    const tokens = new SqlRuntimeTokenStore(executor);
    await tokens.markUsed("rt-1", "2026-01-01T00:00:00.000Z");
    const policy = new SqlRuntimePolicyStore(executor);
    await policy.set({
      rules: { allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: [] },
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const clients = new SqlOAuthClientStore(executor);
    await clients.delete("client-1");
    const codes = new SqlOAuthCodeStore(executor);
    await codes.consume("code-1");
    const keys = new SqlOAuthSigningKeyStore(executor);
    await keys.retire("kid-1");

    const sqlStatements = queries.slice(3).map((query) => query.sql);
    expect(sqlStatements.every((sql) => !sql.includes("?"))).toBe(true);
    expect(sqlStatements[1]).toBe("update runtime_tokens set last_used_at = $1 where id = $2");
    expect(sqlStatements[4]).toContain("set consumed_at = $1");
    expect(sqlStatements[4]).toContain("where code_hash = $2");
    expect(sqlStatements[4]).toContain("expires_at > $3");
  });
});

describe("SQLite synchronous batch isolation", () => {
  it("does not interleave open transactions with concurrent RequestTransaction or runtime writes", async () => {
    const db = new SqliteRuntimeDatabase(":memory:");
    try {
      const now = Date.now();
      await db.oauthTokenStore.add({
        tokenHash: "access-1",
        refreshTokenHash: "refresh-1",
        clientId: "client-1",
        runtimeTokenId: "rt-1",
        scope: "read",
        issuedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: now + 60_000,
        refreshExpiresAt: now + 120_000,
      });

      // Concurrent rotateRefreshToken + RequestTransaction-backed connectionStore.get
      const [rotated, connection] = await Promise.all([
        db.oauthTokenStore.rotateRefreshToken("refresh-1", {
          tokenHash: "access-2",
          refreshTokenHash: "refresh-2",
          clientId: "client-1",
          runtimeTokenId: "rt-1",
          scope: "read",
          issuedAt: "2026-01-02T00:00:00.000Z",
          expiresAt: now + 60_000,
          refreshExpiresAt: now + 120_000,
        }),
        db.connectionStore.get("github", "default"),
      ]);
      expect(rotated?.tokenHash).toBe("access-1");
      expect(rotated?.refreshConsumedAt).toBeTypeOf("number");
      expect(connection).toBeUndefined();

      // Failing rotateRefreshToken (duplicate primary key) interleaved with runtimeTokenStore.add
      // must not roll back the fulfilled runtimeTokenStore.add.
      const [rotationResult, addResult] = await Promise.allSettled([
        db.oauthTokenStore.rotateRefreshToken("refresh-2", {
          tokenHash: "access-1",
          refreshTokenHash: "refresh-3",
          clientId: "client-1",
          runtimeTokenId: "rt-1",
          scope: "read",
          issuedAt: "2026-01-03T00:00:00.000Z",
          expiresAt: now + 60_000,
          refreshExpiresAt: now + 120_000,
        }),
        db.runtimeTokenStore.add({
          id: "rt-concurrent",
          name: "Concurrent token",
          tokenHash: "rt-concurrent-hash",
          allowedActions: [],
          blockedActions: [],
          allowedProxies: [],
          allowedConnections: [],
          createdAt: "2026-01-03T00:00:00.000Z",
        }),
      ]);

      expect(rotationResult.status).toBe("rejected");
      expect(addResult.status).toBe("fulfilled");
      await expect(db.runtimeTokenStore.findById("rt-concurrent")).resolves.toMatchObject({
        id: "rt-concurrent",
      });
      // Old refresh token stayed redeemable after the failed rotation rolled back.
      const retried = await db.oauthTokenStore.findByRefreshTokenHash("refresh-2");
      expect(retried?.refreshConsumedAt).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
