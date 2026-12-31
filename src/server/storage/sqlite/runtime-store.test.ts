import type { TokenPolicy } from "../../../core/action-policy.ts";
import type { RuntimeActionHttpResult } from "../../api/runtime-api.ts";

import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialResolver } from "../../../credential-resolver.ts";
import { runLogCalendar } from "../../actions/run-log-calendar.ts";
import { AesGcmSecretCodec } from "../../secrets/secret-codec.ts";
import { connectionRequestStoreTests } from "../connection-request-store.cases.ts";
import { connectionStoreTests } from "../connection-store.cases.ts";
import { customMcpStoreTests } from "../custom-mcp-store.cases.ts";
import { createDirectoryMigrationSource, defaultMigrationSource } from "../migration-source.ts";
import { RuntimeTokenService } from "../runtime-token-service.ts";
import { saasProjectStoreTests, saasMaintenanceTests } from "../saas-project-store.cases.ts";
import { triggerStoreTests } from "../trigger-store.cases.ts";
import { SqliteRunLogStore, SqliteRuntimeDatabase } from "./runtime-store.ts";

const tempDirs: string[] = [];
const githubProfile = {
  accountId: "github:octocat",
  displayName: "octocat",
  grantedScopes: [],
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("SqliteRuntimeDatabase", () => {
  it("rotates a single grant across two database instances and cleans up the last member", async () => {
    const path = await createDatabasePath();
    const secretCodec = new AesGcmSecretCodec("old");
    const first = new SqliteRuntimeDatabase(path, { secretCodec });
    const second = new SqliteRuntimeDatabase(path, { secretCodec });
    const db = new DatabaseSync(path);
    try {
      const store = first.connectionStore;
      const members = await Promise.all(
        ["gmail", "googledrive"].map(async (service) => ({
          service,
          name: "work",
          generation: await store.getRetirementGeneration(service, "work"),
          subject: "user",
          profile: { ...githubProfile, accountId: "user", displayName: service },
        })),
      );
      const token = {
        authType: "oauth2" as const,
        accessToken: "old-access",
        refreshToken: "old-refresh",
        tokenType: "Bearer",
        expiresAt: new Date(0).toISOString(),
        profile: members[0]!.profile,
        metadata: { oauthClientConfig: { clientSecret: "client-secret" } },
      };
      await store.grants!.create(token, members);
      const refresh = vi.fn(async () => ({
        ...token,
        accessToken: "new-access",
        refreshToken: "new-refresh",
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      }));
      const resolvers = [first, second].map(
        (database) => new CredentialResolver({ store: database.connectionStore, oauthCredentials: { refresh } }),
      );
      const rows = await store.list();
      expect(rows).toHaveLength(2);
      await Promise.all(
        Array.from({ length: 20 }, async (_, i) => {
          const row = rows[i % 2]!;
          if (row.source === "saas") throw new Error("Unexpected SaaS connection");
          await expect(resolvers[i % 2]!.resolve(row)).resolves.toMatchObject({
            accessToken: "new-access",
            profile: { displayName: row.service },
          });
        }),
      );
      expect(refresh).toHaveBeenCalledTimes(1);
      const next = new AesGcmSecretCodec("new");
      await first.rotateSecretCodec(next);
      for (const row of db.prepare("select value from connections").all()) {
        const decoded = await next.decode(String(row.value));
        expect(decoded).not.toMatch(/accessToken|refreshToken|client-secret/);
      }
      const grants = db.prepare("select value from provider_oauth_grants");
      expect(grants.all()).toHaveLength(1);
      expect(JSON.parse(await next.decode(String(grants.get()!.value)))).toMatchObject({ refreshToken: "new-refresh" });
      await store.delete("gmail", "work");
      expect(grants.all()).toHaveLength(1);
      await store.delete("googledrive", "work");
      expect(grants.all()).toHaveLength(0);
    } finally {
      db.close();
      first.close();
      second.close();
    }
  });

  it("decodes only the connection selected by ID", async () => {
    const codec = new AesGcmSecretCodec("lookup-test");
    const database = new SqliteRuntimeDatabase(":memory:", { secretCodec: codec });
    try {
      const credential = {
        authType: "api_key" as const,
        apiKey: "github-token",
        values: {},
        profile: githubProfile,
        metadata: {},
      };
      await database.connectionStore.set("github", "other", credential);
      const selected = await database.connectionStore.set("github", "work", credential);
      const decode = vi.spyOn(codec, "decode");

      await expect(database.connectionStore.getById(selected.id)).resolves.toEqual(selected);
      await expect(database.connectionStore.getById("missing-id")).resolves.toBeUndefined();
      expect(decode).toHaveBeenCalledOnce();
      await database.connectionStore.delete("github", "work");
      await expect(database.connectionStore.getById(selected.id)).resolves.toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("logs applied migrations and the ready state", async () => {
    const databasePath = await createDatabasePath();
    const entries: Array<{ fields: Record<string, unknown>; message: string }> = [];
    const logger = {
      error(fields: Record<string, unknown>, message: string): void {
        entries.push({ fields, message });
      },
      info(fields: Record<string, unknown>, message: string): void {
        entries.push({ fields, message });
      },
      warn(): void {},
    };

    const first = new SqliteRuntimeDatabase(databasePath, { logger });
    first.close();

    const migrations = [
      "0001_runtime.sql",
      "0002_run_service.sql",
      "0003_action_idempotency.sql",
      "0004_action_run_audit.sql",
      "0005_run_retention.sql",
      "0006_connection_identity.sql",
      "0007_runtime_policy.sql",
      "0008_runtime_token_policy.sql",
      "0009_runtime_token_proxy.sql",
      "0010_connection_revision.sql",
      "0011_runtime_token_connection_scope.sql",
      "0012_marketplace.sql",
      "0013_connection_requests.sql",
      "0014_saas_project.sql",
      "0015_saas_cleanup_runtime.sql",
      "0016_trigger_policy.sql",
      "0017_trigger_subscriptions.sql",
      "0018_connection_retirement.sql",
      "0019_trigger_sources.sql",
      "0020_oauth_tables.sql",
      "0021_oauth_refresh_replay.sql",
      "0022_custom_mcp.sql",
      "0023_scope.sql",
      "0024_tenant_connect.sql",
      "0025_custom_mcp_protocol_version.sql",
      "0026_provider_oauth_grants.sql",
      "0027_provider_oauth_clients.sql",
      "0028_git_policy.sql",
    ];
    expect(entries.filter((entry) => entry.message === "sqlite migration started")).toEqual(
      migrations.map((migration) => ({ fields: { migration }, message: "sqlite migration started" })),
    );
    expect(entries.filter((entry) => entry.message === "sqlite migration completed")).toEqual(
      migrations.map((migration) => ({
        fields: { migration, durationMs: expect.any(Number) },
        message: "sqlite migration completed",
      })),
    );
    expect(entries.at(-1)).toEqual({
      fields: {
        migrationCount: migrations.length,
        appliedCount: migrations.length,
        newlyAppliedCount: migrations.length,
        durationMs: expect.any(Number),
      },
      message: "sqlite migrations ready",
    });

    entries.length = 0;
    const reopened = new SqliteRuntimeDatabase(databasePath, { logger });
    reopened.close();
    expect(entries).toEqual([
      {
        fields: {
          migrationCount: migrations.length,
          appliedCount: migrations.length,
          newlyAppliedCount: 0,
          durationMs: expect.any(Number),
        },
        message: "sqlite migrations ready",
      },
    ]);
  });

  it("upgrades existing cleanup tasks with request identity and expiry", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const migrations = defaultMigrationSource.readMigrations("sqlite");
      for (const migration of migrations.filter((entry) => entry.name < "0015_saas_cleanup_runtime.sql")) {
        db.exec(migration.sql);
      }
      db.exec(`
        insert into managed_project values (1, 'managed', 'project', 'https://example.com', '{}');
        insert into connection_requests
          (id, owner, service, state, phase, status, expires_at, created_at, updated_at)
          values ('request-1', 'owner', 'gmail', 'state', 'pending', 'initiated', '2026-09-30T00:00:00Z', 1, 1);
        insert into saas_cleanup
          (id, managed_project_id, provider_config_id, external_user_id, remote_request_id, created_at)
          values ('request:request-1', 'managed', 'config', 'user', 'remote', 1),
                 ('request:missing', 'managed', 'config', 'user', 'unknown', 1);
      `);
      db.exec(migrations.find((entry) => entry.name === "0015_saas_cleanup_runtime.sql")!.sql);
      expect(db.prepare("select cleanup_paused from managed_project").get()).toEqual({ cleanup_paused: 0 });
      expect(
        db.prepare("select service, request_expires_at from saas_cleanup where id = ?").get("request:request-1"),
      ).toEqual({ service: "gmail", request_expires_at: "2026-09-30T00:00:00Z" });
      expect(
        db.prepare("select service, request_expires_at from saas_cleanup where id = ?").get("request:missing"),
      ).toEqual({ service: null, request_expires_at: null });
    } finally {
      db.close();
    }
  });

  it("persists local runtime state across database instances", async () => {
    const databasePath = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(databasePath, { runLimit: 2 });

    const connection = await first.connectionStore.set("github", "default", {
      authType: "api_key",
      apiKey: "github-token",
      values: { apiKey: "github-token" },
      profile: githubProfile,
      metadata: { login: "octocat" },
    });
    await first.oauthClientConfigStore.set({
      service: "gmail",
      clientId: "client-id",
      clientSecret: "client-secret",
      requestedScopes: ["gmail.readonly"],
      extra: { tenant: "default" },
      secretExtra: {},
    });
    await first.oauthStateStore.set({
      service: "gmail",
      retirementGeneration: await first.connectionStore.getRetirementGeneration("gmail", "default"),
      state: "state-1",
      createdAt: "2026-06-30T00:00:00.000Z",
    });
    await first.runLogStore.add({
      id: "run-1",
      service: "hackernews",
      actionId: "hackernews.get_top_stories",
      caller: "http",
      startedAt: "2026-06-30T00:00:00.000Z",
      completedAt: "2026-06-30T00:00:01.000Z",
      durationMs: 1000,
      ok: true,
    });
    first.close();

    const second = new SqliteRuntimeDatabase(databasePath, { runLimit: 2 });
    await expect(second.connectionStore.get("github", "default")).resolves.toMatchObject({
      id: connection.id,
      credential: {
        authType: "api_key",
        apiKey: "github-token",
        metadata: { login: "octocat" },
      },
    });
    await expect(second.oauthClientConfigStore.get("gmail")).resolves.toMatchObject({
      clientId: "client-id",
      clientSecret: "client-secret",
      requestedScopes: ["gmail.readonly"],
      extra: { tenant: "default" },
    });
    await expect(second.oauthStateStore.take("state-1")).resolves.toMatchObject({
      service: "gmail",
      state: "state-1",
    });
    await expect(second.oauthStateStore.take("state-1")).resolves.toBeUndefined();
    await expect(second.runLogStore.list()).resolves.toEqual({
      items: [
        {
          id: "run-1",
          service: "hackernews",
          actionId: "hackernews.get_top_stories",
          caller: "http",
          startedAt: "2026-06-30T00:00:00.000Z",
          completedAt: "2026-06-30T00:00:01.000Z",
          durationMs: 1000,
          ok: true,
        },
      ],
    });
    second.close();
  });

  it("deletes OAuth states created before a cutoff", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    await database.oauthStateStore.set({
      service: "gmail",
      retirementGeneration: await database.connectionStore.getRetirementGeneration("gmail", "default"),
      state: "expired",
      createdAt: "2026-06-30T00:00:00.000Z",
    });
    await database.oauthStateStore.set({
      service: "gmail",
      retirementGeneration: await database.connectionStore.getRetirementGeneration("gmail", "default"),
      state: "current",
      createdAt: "2026-06-30T00:00:01.000Z",
    });

    await database.oauthStateStore.deleteCreatedBefore("2026-06-30T00:00:01.000Z");

    await expect(database.oauthStateStore.take("expired")).resolves.toBeUndefined();
    await expect(database.oauthStateStore.take("current")).resolves.toMatchObject({ state: "current" });
    database.close();
  });

  it("preserves connection identity and rejects stale credential revisions", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    const credential = {
      authType: "api_key" as const,
      apiKey: "github-token",
      values: { apiKey: "github-token" },
      profile: githubProfile,
      metadata: {},
    };

    const created = await database.connectionStore.set("github", "default", credential);
    const updated = await database.connectionStore.set("github", "default", {
      ...credential,
      apiKey: "updated-token",
    });
    expect(updated.id).toBe(created.id);
    expect(updated.revision).not.toBe(created.revision);
    await expect(
      database.connectionStore.updateCredential({
        ...created,
        credential: { ...credential, apiKey: "stale-refreshed-token" },
      }),
    ).resolves.toBe(false);
    await expect(
      database.connectionStore.updateCredential({
        ...updated,
        credential: { ...credential, apiKey: "refreshed-token" },
      }),
    ).resolves.toBe(true);
    await expect(
      database.connectionStore.updateCredential({
        ...updated,
        credential: { ...credential, apiKey: "second-refreshed-token" },
      }),
    ).resolves.toBe(false);
    await expect(database.connectionStore.get("github", "default")).resolves.toMatchObject({
      id: updated.id,
      credential: { apiKey: "refreshed-token" },
    });

    await database.connectionStore.delete("github", "default");
    const recreated = await database.connectionStore.set("github", "default", credential);
    expect(recreated.id).not.toBe(updated.id);
    await expect(
      database.connectionStore.updateCredential({
        ...updated,
        credential: { ...credential, apiKey: "stale-refreshed-token" },
      }),
    ).resolves.toBe(false);
    await expect(database.connectionStore.get("github", "default")).resolves.toMatchObject({
      id: recreated.id,
      credential: { apiKey: "github-token" },
    });
    database.close();
  });

  it("claims, completes, and replays idempotent responses across database instances", async () => {
    const databasePath = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(databasePath);
    const claim = {
      keyHash: "key-hash",
      requestHash: "request-hash",
      claimId: "claim-1",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };

    await expect(first.idempotencyStore.claim(claim)).resolves.toEqual({ kind: "acquired" });
    await expect(first.idempotencyStore.claim({ ...claim, claimId: "claim-2" })).resolves.toEqual({
      kind: "in_progress",
    });
    await expect(
      first.idempotencyStore.claim({ ...claim, requestHash: "different-request", claimId: "claim-3" }),
    ).resolves.toEqual({ kind: "conflict" });
    const response = successResponse({ executionId: "execution-1" });
    await expect(
      first.idempotencyStore.complete({
        keyHash: claim.keyHash,
        requestHash: claim.requestHash,
        claimId: claim.claimId,
        response,
        expiresAt: "2026-07-01T00:00:01.000Z",
      }),
    ).resolves.toBe(true);
    await expect(
      first.idempotencyStore.complete({
        keyHash: claim.keyHash,
        requestHash: claim.requestHash,
        claimId: claim.claimId,
        response,
        expiresAt: "2026-07-01T00:00:02.000Z",
      }),
    ).resolves.toBe(false);
    first.close();

    const second = new SqliteRuntimeDatabase(databasePath);
    await expect(second.idempotencyStore.claim({ ...claim, claimId: "claim-4" })).resolves.toEqual({
      kind: "completed",
      response,
    });
    second.close();
  });

  it("rejects malformed persisted idempotency responses", async () => {
    const databasePath = await createDatabasePath();
    const claim = {
      keyHash: "key-hash",
      requestHash: "request-hash",
      claimId: "claim-1",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };
    const database = new SqliteRuntimeDatabase(databasePath);
    await database.idempotencyStore.claim(claim);
    await database.idempotencyStore.complete({
      ...claim,
      response: successResponse({ executionId: "execution-1" }),
    });
    database.close();

    const raw = new DatabaseSync(databasePath);
    raw
      .prepare("update idempotency_records set response_value = ? where key_hash = ?")
      .run(
        JSON.stringify({ status: 201, body: { success: true, message: "OK", data: null, meta: {} } }),
        claim.keyHash,
      );
    raw.close();

    const reopened = new SqliteRuntimeDatabase(databasePath);
    await expect(reopened.idempotencyStore.claim({ ...claim, claimId: "claim-2" })).rejects.toThrow(
      "Invalid persisted action response",
    );
    reopened.close();
  });

  it("shares in-progress idempotency claims across database instances", async () => {
    const databasePath = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(databasePath);
    const second = new SqliteRuntimeDatabase(databasePath);
    const claim = {
      keyHash: "key-hash",
      requestHash: "request-hash",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };

    await expect(first.idempotencyStore.claim({ ...claim, claimId: "claim-1" })).resolves.toEqual({
      kind: "acquired",
    });
    await expect(second.idempotencyStore.claim({ ...claim, claimId: "claim-2" })).resolves.toEqual({
      kind: "in_progress",
    });
    first.close();
    second.close();
  });

  it("reclaims expired keys without allowing stale claims to complete", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath);
    const first = {
      keyHash: "key-hash",
      requestHash: "request-hash",
      claimId: "claim-1",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-06-30T01:00:00.000Z",
    };
    const second = {
      ...first,
      claimId: "claim-2",
      now: first.expiresAt,
      expiresAt: "2026-06-30T02:00:00.000Z",
    };
    const staleResponse = successResponse({ claim: "stale" });
    const response = successResponse({ claim: "current" });

    await expect(database.idempotencyStore.claim(first)).resolves.toEqual({ kind: "acquired" });
    await expect(database.idempotencyStore.claim(second)).resolves.toEqual({ kind: "acquired" });
    await expect(
      database.idempotencyStore.complete({
        keyHash: first.keyHash,
        requestHash: first.requestHash,
        claimId: first.claimId,
        response: staleResponse,
        expiresAt: "2026-06-30T03:00:00.000Z",
      }),
    ).resolves.toBe(false);
    await expect(
      database.idempotencyStore.complete({
        keyHash: second.keyHash,
        requestHash: second.requestHash,
        claimId: second.claimId,
        response,
        expiresAt: "2026-06-30T03:00:00.000Z",
      }),
    ).resolves.toBe(true);
    await expect(
      database.idempotencyStore.claim({
        ...second,
        claimId: "claim-3",
        now: "2026-06-30T02:30:00.000Z",
      }),
    ).resolves.toEqual({
      kind: "completed",
      response,
    });
    database.close();
  });

  it("keeps only the configured number of recent runs", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath, { runLimit: 2 });

    await database.runLogStore.add(createRun("run-1", "2026-06-30T00:00:00.000Z"));
    await database.runLogStore.add(createRun("run-2", "2026-06-30T00:00:01.000Z"));
    await database.runLogStore.add(createRun("run-3", "2026-06-30T00:00:02.000Z"));

    await expect(database.runLogStore.list()).resolves.toMatchObject({
      items: [{ id: "run-3" }, { id: "run-2" }],
    });
    database.close();
  });

  it("groups runs by service and local start date across a daylight saving change", async () => {
    const database = new SqliteRuntimeDatabase(":memory:");
    const { runLogStore } = database;
    const days = runLogCalendar(2, "America/New_York", Date.parse("2026-03-09T16:00:00Z"));
    await expect(runLogStore.stats({ days })).resolves.toMatchObject({
      dates: ["2026-03-08", "2026-03-09"],
      buckets: [],
    });
    await runLogStore.add(createRun("before", "2026-03-08T04:59:59.999Z"));
    await runLogStore.add(createRun("start", "2026-03-08T05:00:00.000Z"));
    await runLogStore.add(createRun("mid", "2026-03-08T08:00:00.000Z", "clock.now", "clock"));
    await runLogStore.add({
      ...createRun("failed", "2026-03-09T03:59:59.999Z"),
      completedAt: "2026-03-09T04:00:00.123Z",
      durationMs: 124,
      ok: false,
    });
    await runLogStore.add(createRun("next", "2026-03-09T04:00:00.000Z", "gmail.send", "gmail"));
    await runLogStore.add(createRun("end", "2026-03-10T04:00:00.000Z"));
    expect((await runLogStore.stats({ days })).buckets).toEqual([
      { date: "2026-03-09", service: "gmail", total: 1, failed: 0, durationMs: 0 },
      { date: "2026-03-08", service: "hackernews", total: 2, failed: 1, durationMs: 124 },
      { date: "2026-03-08", service: "clock", total: 1, failed: 0, durationMs: 0 },
    ]);
    database.close();
  });

  it("paginates recent runs with a cursor", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath, { runLimit: 4 });

    await database.runLogStore.add(createRun("run-1", "2026-06-30T00:00:00.000Z"));
    await database.runLogStore.add(createRun("run-2", "2026-06-30T00:00:01.000Z"));
    await database.runLogStore.add(createRun("run-3", "2026-06-30T00:00:02.000Z"));

    const first = await database.runLogStore.list({ limit: 2 });
    expect(first.items.map((run) => run.id)).toEqual(["run-3", "run-2"]);
    expect(first.nextCursor).toBeTruthy();

    const second = await database.runLogStore.list({ limit: 2, cursor: first.nextCursor });
    expect(second.items.map((run) => run.id)).toEqual(["run-1"]);
    expect(second.nextCursor).toBeUndefined();
    database.close();
  });

  it("filters recent runs by service before paginating", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath, { runLimit: 5 });

    await database.runLogStore.add(createRun("gmail-1", "2026-06-30T00:00:00.000Z", "mail.search_threads", "gmail"));
    await database.runLogStore.add(createRun("hackernews-1", "2026-06-30T00:00:01.000Z", "news.get_top_stories"));
    await database.runLogStore.add(createRun("gmail-2", "2026-06-30T00:00:02.000Z", "mail.list_threads", "gmail"));

    const first = await database.runLogStore.list({ service: "gmail", limit: 1 });
    expect(first.items.map((run) => run.id)).toEqual(["gmail-2"]);
    expect(first.nextCursor).toBeTruthy();

    const second = await database.runLogStore.list({ service: "gmail", limit: 1, cursor: first.nextCursor });
    expect(second.items.map((run) => run.id)).toEqual(["gmail-1"]);
    expect(second.nextCursor).toBeUndefined();
    database.close();
  });

  it("filters runs by action, caller, and status and reads one run by id", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath, { runLimit: 5 });
    const match = {
      ...createRun("run-match", "2026-06-30T00:00:02.000Z", "gmail.send_message", "gmail"),
      caller: "mcp" as const,
      ok: false,
    };

    await database.runLogStore.add(createRun("run-other", "2026-06-30T00:00:01.000Z"));
    await database.runLogStore.add(match);

    await expect(
      database.runLogStore.list({ actionId: "gmail.send_message", caller: "mcp", ok: false }),
    ).resolves.toMatchObject({ items: [{ id: "run-match" }] });
    await expect(database.runLogStore.get("run-match")).resolves.toEqual(match);
    await expect(database.runLogStore.get("missing")).resolves.toBeUndefined();
    database.close();
  });

  it("applies migrations from a custom migration source", async () => {
    const databasePath = await createDatabasePath();
    const migrationDirectory = join(dirname(databasePath), "migrations");
    await mkdir(migrationDirectory);
    await writeFile(
      join(migrationDirectory, "0001_custom.sql"),
      "create table custom_records (id integer primary key);",
    );

    const database = new SqliteRuntimeDatabase(databasePath, {
      migrations: createDirectoryMigrationSource(migrationDirectory),
    });
    database.close();

    const inspected = new DatabaseSync(databasePath);
    expect(inspected.prepare("select name from runtime_migrations order by name").all()).toEqual([
      { name: "0001_custom.sql" },
    ]);
    expect(
      inspected.prepare("select name from sqlite_master where type = 'table' and name = 'custom_records'").get(),
    ).toEqual({ name: "custom_records" });
    expect(inspected.prepare("select name from sqlite_master where name = 'connections'").get()).toBeUndefined();
    inspected.close();
  });

  it("purges run logs by scope and filters listings by scope", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    await database.runLogStore.add({ ...createRun("run-a", "2026-06-30T00:00:00.000Z"), scope: "tenant-a" });
    await database.runLogStore.add({ ...createRun("run-b", "2026-06-30T00:00:01.000Z"), scope: "tenant-b" });
    await database.runLogStore.add(createRun("run-none", "2026-06-30T00:00:02.000Z"));

    expect((await database.runLogStore.list({ scope: "tenant-a" })).items.map((run) => run.id)).toEqual(["run-a"]);
    await expect(database.runLogStore.deleteByScope("tenant-a")).resolves.toBe(1);
    expect((await database.runLogStore.list()).items.map((run) => run.id)).toEqual(["run-none", "run-b"]);
    await expect(database.runLogStore.deleteByScope("tenant-a")).resolves.toBe(0);
    database.close();
  });

  it("keeps an inserted run when retention cleanup fails", async () => {
    const raw = new DatabaseSync(":memory:");
    for (const migration of [
      "0001_runtime.sql",
      "0002_run_service.sql",
      "0003_action_idempotency.sql",
      "0004_action_run_audit.sql",
      "0005_run_retention.sql",
      "0006_connection_identity.sql",
      "0007_runtime_policy.sql",
      "0008_runtime_token_policy.sql",
      "0009_runtime_token_proxy.sql",
      "0010_connection_revision.sql",
      "0011_runtime_token_connection_scope.sql",
      "0023_scope.sql",
      "0024_tenant_connect.sql",
    ]) {
      raw.exec(readFileSync(new URL(`../../../../migrations/${migration}`, import.meta.url), "utf8"));
    }
    const store = new SqliteRunLogStore(raw, 1);
    await store.add(createRun("run-1", "2026-06-30T00:00:00.000Z"));
    raw.exec(`
      create trigger fail_run_retention before delete on runs begin
        select raise(abort, 'retention failed');
      end;
    `);

    await expect(store.add(createRun("run-2", "2026-06-30T00:00:01.000Z"))).resolves.toEqual({
      retentionApplied: false,
    });
    await expect(store.get("run-2")).resolves.toMatchObject({ id: "run-2" });
    raw.close();
  });

  it("applies pending runtime migrations to existing local databases", async () => {
    const databasePath = await createDatabasePath();
    const legacy = new DatabaseSync(databasePath);
    legacy.exec(readFileSync(new URL("../../../../migrations/0001_runtime.sql", import.meta.url), "utf8"));
    legacy
      .prepare("insert into connections (service, connection_name, value, updated_at) values (?, ?, ?, ?)")
      .run(
        "github",
        "default",
        JSON.stringify({ authType: "api_key", apiKey: "legacy-token", values: {}, metadata: {} }),
        "2026-06-30T00:00:00.000Z",
      );
    legacy
      .prepare(
        `
        insert into runs (id, action_id, started_at, completed_at, ok, value)
        values (?, ?, ?, ?, ?, ?)
      `,
      )
      .run(
        "legacy-github",
        "github.search_issues",
        "2026-06-30T00:00:00.000Z",
        "2026-06-30T00:00:01.000Z",
        1,
        JSON.stringify({
          id: "legacy-github",
          actionId: "github.search_issues",
          caller: "http",
          startedAt: "2026-06-30T00:00:00.000Z",
          completedAt: "2026-06-30T00:00:01.000Z",
          durationMs: 1000,
          ok: true,
          connectionId: "github:default",
        }),
      );
    legacy
      .prepare("insert into runtime_tokens (id, name, token_hash, created_at) values (?, ?, ?, ?)")
      .run("legacy-token", "Legacy", "legacy-hash", "2026-06-30T00:00:00.000Z");
    legacy.close();

    const migrated = new SqliteRuntimeDatabase(databasePath, { runLimit: 5 });
    await expect(migrated.runLogStore.list({ service: "github" })).resolves.toMatchObject({
      items: [{ id: "legacy-github", service: "github" }],
    });
    const migratedConnection = await migrated.connectionStore.get("github", "default");
    expect(migratedConnection).toMatchObject({ credential: { apiKey: "legacy-token" } });
    expect(migratedConnection?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await expect(migrated.runLogStore.get("legacy-github")).resolves.toMatchObject({
      connectionId: migratedConnection?.id,
    });
    await expect(migrated.runtimeTokenStore.list()).resolves.toMatchObject([
      {
        id: "legacy-token",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [],
      },
    ]);
    await expect(migrated.runtimePolicyStore.get()).resolves.toBeUndefined();
    await expect(
      migrated.idempotencyStore.claim({
        keyHash: "key-hash",
        requestHash: "request-hash",
        claimId: "claim-1",
        now: "2026-06-30T00:00:00.000Z",
        expiresAt: "2026-07-01T00:00:00.000Z",
      }),
    ).resolves.toEqual({ kind: "acquired" });
    migrated.close();

    const inspected = new DatabaseSync(databasePath);
    expect(inspected.prepare("select caller from runs where id = ?").get("legacy-github")).toEqual({ caller: "http" });
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0004_action_run_audit.sql"),
    ).toBeDefined();
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0005_run_retention.sql"),
    ).toBeDefined();
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0006_connection_identity.sql"),
    ).toBeDefined();
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0007_runtime_policy.sql"),
    ).toBeDefined();
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0008_runtime_token_policy.sql"),
    ).toBeDefined();
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0009_runtime_token_proxy.sql"),
    ).toBeDefined();
    expect(
      inspected.prepare("select name from runtime_migrations where name = ?").get("0010_connection_revision.sql"),
    ).toBeDefined();
    expect(
      inspected
        .prepare("select name from runtime_migrations where name = ?")
        .get("0011_runtime_token_connection_scope.sql"),
    ).toBeDefined();
    expect(inspected.prepare("pragma table_info(connections)").all()).toContainEqual(
      expect.objectContaining({ name: "id", notnull: 1 }),
    );
    expect(inspected.prepare("pragma table_info(connections)").all()).toContainEqual(
      expect.objectContaining({ name: "revision", notnull: 1 }),
    );
    expect(
      inspected
        .prepare("select name from sqlite_master where type = 'index' and name = ?")
        .get("runs_started_at_id_idx"),
    ).toBeDefined();
    inspected.close();
  });

  it("encrypts stored credentials when a secret codec is configured", async () => {
    const databasePath = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("local-test-key"),
    });

    await first.connectionStore.set("github", "default", {
      authType: "api_key",
      apiKey: "github-token",
      values: { apiKey: "github-token" },
      profile: githubProfile,
      metadata: {},
    });
    const claim = {
      keyHash: "key-hash",
      requestHash: "request-hash",
      claimId: "claim-1",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };
    await first.idempotencyStore.claim(claim);
    await first.idempotencyStore.complete({
      keyHash: claim.keyHash,
      requestHash: claim.requestHash,
      claimId: claim.claimId,
      response: successResponse({ token: "idempotency-secret" }),
      expiresAt: claim.expiresAt,
    });
    first.close();

    await expectDatabaseDirectoryNotToContain(databasePath, "github-token");
    await expectDatabaseDirectoryNotToContain(databasePath, "idempotency-secret");

    const second = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("local-test-key"),
    });
    await expect(second.connectionStore.get("github", "default")).resolves.toMatchObject({
      credential: {
        authType: "api_key",
        apiKey: "github-token",
      },
    });
    await expect(second.idempotencyStore.claim({ ...claim, claimId: "claim-2" })).resolves.toEqual({
      kind: "completed",
      response: successResponse({ token: "idempotency-secret" }),
    });
    second.close();
  });

  it("encrypts pending OAuth state while keeping legacy plaintext state readable", async () => {
    const databasePath = await createDatabasePath();
    const encrypted = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("local-test-key"),
    });
    await encrypted.oauthStateStore.set({
      service: "github",
      retirementGeneration: await encrypted.connectionStore.getRetirementGeneration("github", "default"),
      state: "state-encrypted",
      createdAt: "2026-06-30T00:00:00.000Z",
      clientConfig: {
        service: "github",
        clientId: "client-id",
        clientSecret: "client-secret",
        extra: {},
        secretExtra: {},
      },
    });
    const inspected = new DatabaseSync(databasePath);
    const stored = inspected.prepare("select value from oauth_states where state = ?").get("state-encrypted") as {
      value: string;
    };
    expect(stored.value).toMatch(/^enc:v1:/);
    expect(stored.value).not.toContain("client-secret");
    inspected.close();
    await expect(encrypted.oauthStateStore.take("state-encrypted")).resolves.toMatchObject({
      clientConfig: { clientSecret: "client-secret" },
    });
    encrypted.close();

    const legacy = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("local-test-key"),
    });
    const plainState = {
      service: "github",
      state: "state-legacy",
      createdAt: "2026-06-30T00:00:00.000Z",
    };
    const raw = new DatabaseSync(databasePath);
    raw
      .prepare("insert into oauth_states (state, value, created_at) values (?, ?, ?)")
      .run(plainState.state, JSON.stringify(plainState), plainState.createdAt);
    raw.close();
    await expect(legacy.oauthStateStore.take("state-legacy")).resolves.toEqual(plainState);
    legacy.close();
  });

  it("stores runtime token hashes and supports verification and revocation", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath);
    const tokens = new RuntimeTokenService(database.runtimeTokenStore);
    await expect(database.runtimeTokenStore.hasAny()).resolves.toBe(false);

    const created = await tokens.createToken("Claude Desktop", {
      allowedActions: ["github.*"],
      blockedActions: ["github.delete_repository"],
      allowedProxies: ["github"],
      allowedConnections: ["example:work"],
    });
    expect(created.token).toMatch(/^oct_/);
    await expect(database.runtimeTokenStore.hasAny()).resolves.toBe(true);
    expect(created.record.name).toBe("Claude Desktop");
    expect(created.record.tokenHash).not.toBe(created.token);
    expect(created.record.allowedConnections).toEqual(["example:work"]);
    await expectDatabaseDirectoryNotToContain(databasePath, created.token);

    await expect(tokens.verifyToken(created.token)).resolves.toBe(true);
    const [listed] = await tokens.listTokens();
    expect(listed).toMatchObject({
      id: created.record.id,
      name: "Claude Desktop",
      allowedActions: ["github.*"],
      blockedActions: ["github.delete_repository"],
      allowedProxies: ["github"],
      allowedConnections: ["example:work"],
    });
    expect(listed?.lastUsedAt).toBeTruthy();
    expect(JSON.stringify(listed)).not.toContain(created.token);
    await expect(tokens.resolveToken(created.token)).resolves.toMatchObject({
      tokenId: created.record.id,
      allowedConnections: ["example:work"],
    });

    await expect(
      tokens.updateTokenPolicy(created.record.id, {
        allowedActions: ["github.get_current_user"],
        blockedActions: [],
        allowedProxies: ["slack"],
        allowedConnections: ["example:personal"],
      }),
    ).resolves.toMatchObject({
      allowedActions: ["github.get_current_user"],
      blockedActions: [],
      allowedProxies: ["slack"],
      allowedConnections: ["example:personal"],
    });
    await expect(tokens.resolveToken(created.token)).resolves.toMatchObject({
      allowedActions: ["github.get_current_user"],
      blockedActions: [],
      allowedProxies: ["slack"],
      allowedConnections: ["example:personal"],
    });

    await expect(tokens.revokeToken(created.record.id)).resolves.toBe(true);
    await expect(database.runtimeTokenStore.hasAny()).resolves.toBe(false);
    await expect(tokens.listTokens()).resolves.toEqual([]);
    await expect(tokens.verifyToken(created.token)).resolves.toBe(false);
    await expect(tokens.revokeToken(created.record.id)).resolves.toBe(false);
    database.close();
  });

  it("rebinds token lookups and last-use updates independently", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const store = database.runtimeTokenStore;
      const tokens = new RuntimeTokenService(store);
      const first = await tokens.createToken("First");
      const second = await tokens.createToken("Second");
      const earlier = "2026-09-30T00:00:00.000Z";
      const later = "2026-09-30T00:01:00.000Z";

      await store.markUsed(first.record.id, earlier);
      await store.markUsed(second.record.id, later);
      await expect(store.findByHash(first.record.tokenHash)).resolves.toMatchObject({
        id: first.record.id,
        lastUsedAt: earlier,
      });
      await expect(store.findByHash("missing-hash")).resolves.toBeUndefined();
      await expect(store.findByHash(second.record.tokenHash)).resolves.toMatchObject({
        id: second.record.id,
        lastUsedAt: later,
      });
      await store.markUsed(first.record.id, later);
      await store.markUsed("missing-id", earlier);
      await expect(store.findByHash(first.record.tokenHash)).resolves.toMatchObject({ lastUsedAt: later });
      await expect(store.findByHash(second.record.tokenHash)).resolves.toMatchObject({ lastUsedAt: later });
    } finally {
      database.close();
    }
  });

  it("observes token changes from another connection and after reopening", async () => {
    const databasePath = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(databasePath);
    let token: string;
    let tokenId: string;
    try {
      const tokens = new RuntimeTokenService(first.runtimeTokenStore);
      const created = await tokens.createToken("Shared");
      token = created.token;
      tokenId = created.record.id;
      await expect(tokens.verifyToken(token)).resolves.toBe(true);

      const second = new SqliteRuntimeDatabase(databasePath);
      try {
        const policy: TokenPolicy = {
          allowedGit: [{ connectionId: "example:work", repository: "acme/demo", access: "write" }],
          allowedActions: ["github.*"],
          blockedActions: ["github.delete_repository"],
          allowedProxies: ["github"],
          allowedConnections: ["example:work"],
        };
        await second.runtimeTokenStore.updatePolicy(tokenId, policy);
        await expect(tokens.resolveToken(token)).resolves.toMatchObject(policy);
      } finally {
        second.close();
      }
    } finally {
      first.close();
    }

    const reopened = new SqliteRuntimeDatabase(databasePath);
    try {
      const tokens = new RuntimeTokenService(reopened.runtimeTokenStore);
      await expect(tokens.resolveToken(token)).resolves.toMatchObject({
        tokenId,
        allowedConnections: ["example:work"],
      });
      const writer = new SqliteRuntimeDatabase(databasePath);
      try {
        await writer.runtimeTokenStore.revoke(tokenId);
        await expect(tokens.verifyToken(token)).resolves.toBe(false);
      } finally {
        writer.close();
      }
    } finally {
      reopened.close();
    }
  });

  it("defaults omitted allowedConnections to an unrestricted empty list", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath);
    const tokens = new RuntimeTokenService(database.runtimeTokenStore);
    const created = await tokens.createToken("Open token");
    expect(created.record.allowedConnections).toEqual([]);
    await expect(tokens.listTokens()).resolves.toMatchObject([{ allowedConnections: [] }]);
    await expect(tokens.resolveToken(created.token)).resolves.toMatchObject({ allowedConnections: [] });
    database.close();
  });

  it("persists the singleton runtime policy", async () => {
    const databasePath = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(databasePath);
    const record = {
      rules: {
        allowedActions: ["github.*"],
        blockedActions: ["github.delete_repository"],
        allowedProxies: ["github"],
        blockedProxies: [],
      },
      updatedAt: "2026-07-20T00:00:00.000Z",
    };

    await expect(first.runtimePolicyStore.get()).resolves.toBeUndefined();
    await first.runtimePolicyStore.set(record);
    first.close();

    const second = new SqliteRuntimeDatabase(databasePath);
    await expect(second.runtimePolicyStore.get()).resolves.toEqual(record);
    second.close();
  });

  it("resets runtime data", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath);
    await database.connectionStore.set("github", "default", {
      authType: "api_key",
      apiKey: "github-token",
      values: { apiKey: "github-token" },
      profile: githubProfile,
      metadata: {},
    });
    await database.runLogStore.add(createRun("run-1", "2026-06-30T00:00:00.000Z"));
    await database.runtimePolicyStore.set({
      rules: {
        allowedActions: ["github.*"],
        blockedActions: [],
        allowedProxies: [],
        blockedProxies: [],
      },
      updatedAt: "2026-07-20T00:00:00.000Z",
    });
    await database.idempotencyStore.claim({
      keyHash: "key-hash",
      requestHash: "request-hash",
      claimId: "claim-1",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-07-01T00:00:00.000Z",
    });

    database.resetRuntimeData();

    await expect(database.connectionStore.get("github", "default")).resolves.toBeUndefined();
    await expect(database.runLogStore.list()).resolves.toEqual({ items: [] });
    await expect(database.runtimePolicyStore.get()).resolves.toBeUndefined();
    await expect(
      database.idempotencyStore.claim({
        keyHash: "key-hash",
        requestHash: "request-hash",
        claimId: "claim-2",
        now: "2026-06-30T00:01:00.000Z",
        expiresAt: "2026-07-01T00:01:00.000Z",
      }),
    ).resolves.toEqual({ kind: "acquired" });
    database.close();
  });

  it("rotates stored secret encryption without resetting other runtime data", async () => {
    const databasePath = await createDatabasePath();
    const database = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("old-key"),
    });
    const tokens = new RuntimeTokenService(database.runtimeTokenStore);
    const token = await tokens.createToken("Claude Desktop");
    const connection = await database.connectionStore.set("github", "default", {
      authType: "api_key",
      apiKey: "github-token",
      values: { apiKey: "github-token" },
      profile: githubProfile,
      metadata: {},
    });
    const triggerRecord = {
      id: "rotation-trigger",
      mode: "webhook" as const,
      tokenId: token.record.id,
      service: "github",
      connectionId: connection.id,
      connectionRevision: connection.revision,
      providerAccountId: githubProfile.accountId,
      triggerId: "github.on_repo_event",
      requestKey: "binding",
      config: { owner: "octocat", repo: "repository" },
      endpointUrl: "https://callback.example/hook",
      callbackNonce: "rotation-nonce",
      callbackSecret: "private-trigger-secret",
      checkpoint: null,
      subscription: { hookId: "private-hook" },
      reconcileAt: 1_000,
      status: "active" as const,
    };
    await database.triggerStore.insertFlowTrigger(triggerRecord);
    await database.oauthClientConfigStore.set({
      service: "gmail",
      clientId: "client-id",
      clientSecret: "client-secret",
      extra: {},
      secretExtra: {},
    });
    await database.oauthStateStore.set({
      service: "gmail",
      retirementGeneration: await database.connectionStore.getRetirementGeneration("gmail", "default"),
      state: "state-rotation",
      createdAt: "2026-06-30T00:00:00.000Z",
      clientConfig: {
        service: "gmail",
        clientId: "state-client-id",
        clientSecret: "state-client-secret",
        extra: {},
        secretExtra: {},
      },
    });
    const claim = {
      keyHash: "key-hash",
      requestHash: "request-hash",
      claimId: "claim-1",
      now: "2026-06-30T00:00:00.000Z",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };
    await database.idempotencyStore.claim(claim);
    await database.idempotencyStore.complete({
      keyHash: claim.keyHash,
      requestHash: claim.requestHash,
      claimId: claim.claimId,
      response: successResponse({ token: "rotated-idempotency-secret" }),
      expiresAt: claim.expiresAt,
    });
    await database.runLogStore.add(createRun("run-1", "2026-06-30T00:00:00.000Z"));
    await database.rotateSecretCodec(new AesGcmSecretCodec("new-key"));
    database.close();

    const withOldKey = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("old-key"),
    });
    await expect(withOldKey.connectionStore.get("github", "default")).rejects.toThrow();
    await expect(withOldKey.triggerStore.getFlowTrigger(triggerRecord.id)).rejects.toThrow();
    await expect(withOldKey.idempotencyStore.claim({ ...claim, claimId: "claim-2" })).rejects.toThrow();
    withOldKey.close();

    const withNewKey = new SqliteRuntimeDatabase(databasePath, {
      secretCodec: new AesGcmSecretCodec("new-key"),
    });
    await expect(withNewKey.connectionStore.get("github", "default")).resolves.toMatchObject({
      credential: {
        authType: "api_key",
        apiKey: "github-token",
      },
    });
    await expect(withNewKey.triggerStore.getFlowTrigger(triggerRecord.id)).resolves.toEqual(triggerRecord);
    await expect(withNewKey.oauthClientConfigStore.get("gmail")).resolves.toMatchObject({
      clientSecret: "client-secret",
    });
    await expect(withNewKey.oauthStateStore.take("state-rotation")).resolves.toMatchObject({
      clientConfig: { clientSecret: "state-client-secret" },
    });
    await expect(withNewKey.runtimeTokenStore.list()).resolves.toMatchObject([{ id: token.record.id }]);
    await expect(withNewKey.runLogStore.list()).resolves.toMatchObject({ items: [{ id: "run-1" }] });
    await expect(withNewKey.idempotencyStore.claim({ ...claim, claimId: "claim-3" })).resolves.toEqual({
      kind: "completed",
      response: successResponse({ token: "rotated-idempotency-secret" }),
    });
    withNewKey.close();
  });
});

async function createDatabasePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "oomol-connect-"));
  tempDirs.push(dir);
  return join(dir, "connect.sqlite");
}

function createRun(id: string, startedAt: string, actionId = "hackernews.get_top_stories", service = "hackernews") {
  return {
    id,
    service,
    actionId,
    caller: "http" as const,
    startedAt,
    completedAt: startedAt,
    durationMs: 0,
    ok: true,
  };
}

function successResponse(data: unknown): RuntimeActionHttpResult {
  return {
    status: 200,
    body: {
      success: true,
      message: "OK",
      data,
      meta: {},
    },
  };
}

async function expectDatabaseDirectoryNotToContain(databasePath: string, needle: string): Promise<void> {
  const dir = dirname(databasePath);
  const entries = await readdir(dir);
  for (const entry of entries) {
    const bytes = await readFile(join(dir, entry), "utf8");
    expect(bytes).not.toContain(needle);
  }
}

describe("SQLite connection requests", () => {
  let database: SqliteRuntimeDatabase;
  beforeEach(() => {
    database = new SqliteRuntimeDatabase(":memory:", { secretCodec: new AesGcmSecretCodec("saas-test") });
  });
  afterEach(() => {
    database.close();
  });
  connectionRequestStoreTests(() => database);
  connectionStoreTests(() => database);
  customMcpStoreTests(() => database);
  triggerStoreTests(() => database);
  saasProjectStoreTests(() => database);
});

it("rolls back credential writes when the request success update fails and recovers after restart", async () => {
  const databasePath = await createDatabasePath();
  const codec = new AesGcmSecretCodec("request-secret-key");
  let database = new SqliteRuntimeDatabase(databasePath, { secretCodec: codec });
  const inspect = new DatabaseSync(databasePath);
  const request = {
    connectionRequestId: "request",
    state: "state",
    owner: "admin",
    service: "github",
    connectionName: "new",
    retirementGeneration: await database.connectionStore.getRetirementGeneration("github", "new"),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    clientConfig: { service: "github", clientId: "id", clientSecret: "client-secret", extra: {}, secretExtra: {} },
  };
  try {
    await database.connectionRequestStore.create(request);
    expect(inspect.prepare("select value from connection_requests").get()?.value).not.toContain("client-secret");
    database.close();
    database = new SqliteRuntimeDatabase(databasePath, { secretCodec: codec });
    expect(await database.connectionRequestStore.claim("state")).toEqual(request);
    inspect.exec(
      "create trigger fail_request_success before update of status on connection_requests when new.status = 'connected' begin select raise(abort, 'injected failure'); end",
    );
    const credential = {
      authType: "api_key" as const,
      apiKey: "key",
      values: { apiKey: "key" },
      profile: githubProfile,
      metadata: {},
    };
    await expect(database.connectionRequestStore.complete(request, credential)).rejects.toThrow("injected failure");
    expect(await database.connectionStore.list()).toEqual([]);
    expect(await database.connectionRequestStore.get("request", "admin")).toMatchObject({
      status: "initiated",
      appId: null,
    });
    inspect.exec("drop trigger fail_request_success");
    await database.connectionRequestStore.complete(request, credential);
    const result = await database.connectionRequestStore.get("request", "admin");
    database.close();
    database = new SqliteRuntimeDatabase(databasePath, { secretCodec: codec });
    expect(await database.connectionRequestStore.get("request", "admin")).toEqual(result);
    expect(result?.status).toBe("connected");
    expect(inspect.prepare("select value from connection_requests").get()?.value).toBeNull();
  } finally {
    inspect.close();
    database.close();
  }
});

it("rotates pending connection-request secrets together with the runtime credentials", async () => {
  const path = await createDatabasePath();
  const oldCodec = new AesGcmSecretCodec("old-request-key");
  const newCodec = new AesGcmSecretCodec("new-request-key");
  const database = new SqliteRuntimeDatabase(path, { secretCodec: oldCodec });
  const request = {
    connectionRequestId: "rotate",
    state: "rotate-state",
    owner: "admin",
    service: "github",
    connectionName: "new",
    retirementGeneration: await database.connectionStore.getRetirementGeneration("github", "new"),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    clientConfig: { service: "github", clientId: "client", clientSecret: "secret", extra: {}, secretExtra: {} },
  };
  await database.connectionRequestStore.create(request);
  await database.rotateSecretCodec(newCodec);
  database.close();
  const reopened = new SqliteRuntimeDatabase(path, { secretCodec: newCodec });
  try {
    expect(await reopened.connectionRequestStore.claim(request.state)).toEqual(request);
  } finally {
    reopened.close();
  }
});

describe("SQLite SaaS maintenance", () => {
  let database: SqliteRuntimeDatabase;
  let path: string;
  beforeEach(async () => {
    path = await createDatabasePath();
    database = new SqliteRuntimeDatabase(path, { secretCodec: new AesGcmSecretCodec("saas-test") });
  });
  afterEach(() => database.close());
  saasMaintenanceTests(
    () => database,
    async (secretCodec) => {
      database.close();
      database = new SqliteRuntimeDatabase(path, { secretCodec });
    },
  );
});
it("upgrades old connections as local and refuses unencrypted SaaS configuration", async () => {
  const path = await createDatabasePath();
  const { defaultMigrationSource } = await import("../migration-source.ts");
  const database = new SqliteRuntimeDatabase(path, {
    migrations: {
      readMigrations: (dialect) =>
        defaultMigrationSource.readMigrations(dialect).filter((migration) => migration.name < "0014"),
    },
  });
  database.close();
  const raw = new DatabaseSync(path);
  raw
    .prepare(
      "insert into connections (id, revision, service, connection_name, value, updated_at) values (?, ?, ?, ?, ?, ?)",
    )
    .run("legacy", "revision", "public", "default", JSON.stringify({ authType: "no_auth" }), new Date().toISOString());
  const upgraded = new SqliteRuntimeDatabase(path);
  try {
    expect(await upgraded.connectionStore.get("public", "default")).toMatchObject({
      id: "legacy",
      revision: "revision",
      credential: { authType: "no_auth" },
    });
    expect(raw.prepare("select source from connections").get()?.source).toBe("local");
    await expect(
      upgraded.saasProjectStore.saveProject({
        id: "project",
        projectId: "project",
        baseUrl: "https://example.com",
        apiKey: "secret",
      }),
    ).rejects.toThrow("encrypted storage");
    expect(await upgraded.saasProjectStore.getProject()).toBeUndefined();
  } finally {
    raw.close();
    upgraded.close();
  }
});

it("rolls back a SaaS reconnect and its cleanup when the terminal request write fails", async () => {
  const path = await createDatabasePath();
  const codec = new AesGcmSecretCodec("test-key");
  let database = new SqliteRuntimeDatabase(path, { secretCodec: codec });
  const raw = new DatabaseSync(path);
  const project = { id: "project", projectId: "project", baseUrl: "https://example.com", apiKey: "project-secret" };
  try {
    await database.saasProjectStore.saveProject(project);
    const pending = {
      connectionRequestId: "first",
      connectionId: "connection",
      owner: "admin",
      service: "github",
      connectionName: "default",
      managedProjectId: project.id,
      providerConfigId: "config",
      externalUserId: "user",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const candidate = {
      connectedAccountId: "old-account",
      profile: githubProfile,
      status: "active" as const,
      comment: null,
    };
    const first = await database.connectionRequestStore.createSaas(pending);
    await database.connectionRequestStore.saveSaasRequest(first, "remote-first");
    await database.connectionRequestStore.saveSaasCandidate(first, candidate);
    await database.connectionRequestStore.completeSaas(first);
    const original = (await database.connectionStore.get("github", "default"))!;
    const next = await database.connectionRequestStore.createSaas({
      ...pending,
      connectionRequestId: "second",
      target: { id: original.id, revision: original.revision },
    });
    await database.connectionRequestStore.saveSaasRequest(next, "remote-second");
    await database.connectionRequestStore.saveSaasCandidate(next, { ...candidate, connectedAccountId: "new-account" });
    expect(raw.prepare("select value from managed_project").get()?.value).not.toContain("project-secret");
    expect(
      raw.prepare("select candidate_value from connection_requests where id = 'second'").get()?.candidate_value,
    ).not.toContain("octocat");
    raw.exec(
      "create trigger fail_saas_success before update of status on connection_requests when new.status = 'connected' begin select raise(abort, 'injected failure'); end",
    );
    await expect(database.connectionRequestStore.completeSaas(next)).rejects.toThrow("injected failure");
    expect(await database.connectionStore.get("github", "default")).toEqual(original);
    expect(await database.saasProjectStore.claimCleanup(Date.now())).toBeUndefined();
    raw.exec("drop trigger fail_saas_success");
    database.close();
    database = new SqliteRuntimeDatabase(path, { secretCodec: codec });
    const recovered = await database.connectionRequestStore.claimSaas("second", "admin", Date.now() + 46_000);
    expect(await database.connectionRequestStore.completeSaas(recovered!)).toBe("connected");
    expect((await database.saasProjectStore.claimCleanup(Date.now()))?.connectedAccountId).toBe("old-account");
  } finally {
    raw.close();
    database.close();
  }
});

describe("SqliteOAuthClientStore", () => {
  it("round-trips client records", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const record = {
        clientId: "client-1",
        clientName: "ChatGPT",
        registrationType: "dcr" as const,
        redirectUris: ["https://chatgpt.com/oidc/callback", "http://127.0.0.1:1455/callback"],
        scopes: ["mcp:access", "offline_access"],
        tokenEndpointAuthMethod: "none" as const,
        createdAt: "2026-11-03T00:00:00.000Z",
      };
      await database.oauthClientStore.add(record);
      expect(await database.oauthClientStore.get("client-1")).toEqual(record);
      expect(await database.oauthClientStore.list()).toEqual([record]);

      const updated = { ...record, clientName: "ChatGPT (renamed)", rotatedAt: "2026-11-03T01:00:00.000Z" };
      await database.oauthClientStore.update(updated);
      expect(await database.oauthClientStore.get("client-1")).toEqual(updated);
      expect(await database.oauthClientStore.delete("client-1")).toBe(true);
      expect(await database.oauthClientStore.get("client-1")).toBeUndefined();
      expect(await database.oauthClientStore.delete("client-1")).toBe(false);
    } finally {
      database.close();
    }
  });
});

describe("SqliteOAuthCodeStore", () => {
  it("consumes an authorization code exactly once", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const now = Date.now();
      const record = {
        codeHash: "code-hash-1",
        clientId: "client-1",
        redirectUri: "https://chatgpt.com/oidc/callback",
        scope: "mcp:access",
        codeChallenge: "challenge",
        resource: "https://mcp.example.com",
        runtimeTokenId: "token-1",
        issuedAt: new Date(now).toISOString(),
        expiresAt: now + 60_000,
      };
      await database.oauthCodeStore.add(record);

      const consumed = await database.oauthCodeStore.consume("code-hash-1");
      expect(consumed).toMatchObject({ codeHash: "code-hash-1", consumedAt: expect.any(Number) });
      expect(await database.oauthCodeStore.consume("code-hash-1")).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("rejects expired codes and deletes them", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const now = Date.now();
      await database.oauthCodeStore.add({
        codeHash: "expired",
        clientId: "client-1",
        redirectUri: "https://chatgpt.com/oidc/callback",
        scope: "mcp:access",
        runtimeTokenId: "token-1",
        issuedAt: new Date(now - 120_000).toISOString(),
        expiresAt: now - 60_000,
      });
      expect(await database.oauthCodeStore.consume("expired")).toBeUndefined();
      await database.oauthCodeStore.deleteExpired(now);
      expect(await database.oauthCodeStore.consume("expired")).toBeUndefined();
    } finally {
      database.close();
    }
  });
});

describe("SqliteOAuthTokenStore", () => {
  it("round-trips tokens and revokes by grant", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const now = Date.now();
      const base = {
        clientId: "client-1",
        runtimeTokenId: "grant-1",
        scope: "mcp:access",
        resource: "https://mcp.example.com",
        issuedAt: new Date(now).toISOString(),
        expiresAt: now + 3_600_000,
      };
      await database.oauthTokenStore.add({ ...base, tokenHash: "access-1", refreshTokenHash: "refresh-1" });
      await database.oauthTokenStore.add({ ...base, tokenHash: "access-2", runtimeTokenId: "grant-2" });

      expect(await database.oauthTokenStore.findByAccessTokenHash("access-1")).toMatchObject({
        tokenHash: "access-1",
        refreshTokenHash: "refresh-1",
      });
      expect(await database.oauthTokenStore.findByRefreshTokenHash("refresh-1")).toMatchObject({
        tokenHash: "access-1",
      });
      expect(await database.oauthTokenStore.findByRefreshTokenHash("access-1")).toBeUndefined();
      expect((await database.oauthTokenStore.listByClient("client-1")).map((t) => t.tokenHash)).toEqual([
        "access-1",
        "access-2",
      ]);

      expect(await database.oauthTokenStore.revokeByGrant("client-1", "grant-1")).toBe(1);
      expect(await database.oauthTokenStore.revokeByGrant("client-1", "grant-1")).toBe(0);
      expect((await database.oauthTokenStore.findByAccessTokenHash("access-1"))?.revokedAt).toEqual(expect.any(Number));
      expect((await database.oauthTokenStore.findByAccessTokenHash("access-2"))?.revokedAt).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("rotates refresh tokens atomically with their successor", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const now = Date.now();
      const base = {
        clientId: "client-1",
        runtimeTokenId: "grant-1",
        scope: "mcp:access offline_access",
        issuedAt: new Date(now).toISOString(),
        expiresAt: now + 3_600_000,
        refreshExpiresAt: now + 86_400_000,
      };
      await database.oauthTokenStore.add({ ...base, tokenHash: "access-1", refreshTokenHash: "refresh-1" });

      const consumed = await database.oauthTokenStore.rotateRefreshToken("refresh-1", {
        ...base,
        tokenHash: "access-1b",
        refreshTokenHash: "refresh-1b",
      });
      expect(consumed).toMatchObject({
        tokenHash: "access-1",
        clientId: "client-1",
        refreshTokenHash: "refresh-1",
        refreshConsumedAt: expect.any(Number),
      });
      expect(await database.oauthTokenStore.findByAccessTokenHash("access-1b")).toMatchObject({
        tokenHash: "access-1b",
        refreshTokenHash: "refresh-1b",
      });

      // The consumed row stays findable by hash (with refreshConsumedAt set)
      // so a replayed token maps back to its grant, but a second rotation
      // fails, inserts nothing, and leaves the store unchanged.
      expect(
        await database.oauthTokenStore.rotateRefreshToken("refresh-1", {
          ...base,
          tokenHash: "access-1c",
          refreshTokenHash: "refresh-1c",
        }),
      ).toBeUndefined();
      expect(await database.oauthTokenStore.findByRefreshTokenHash("refresh-1")).toMatchObject({
        tokenHash: "access-1",
        refreshConsumedAt: expect.any(Number),
      });
      expect(await database.oauthTokenStore.findByAccessTokenHash("access-1c")).toBeUndefined();

      // Revoked tokens are not rotatable, and no successor is inserted.
      await database.oauthTokenStore.add({
        ...base,
        tokenHash: "access-2",
        refreshTokenHash: "refresh-2",
        revokedAt: now,
      });
      expect(
        await database.oauthTokenStore.rotateRefreshToken("refresh-2", {
          ...base,
          tokenHash: "access-2b",
          refreshTokenHash: "refresh-2b",
        }),
      ).toBeUndefined();
      expect(await database.oauthTokenStore.findByAccessTokenHash("access-2b")).toBeUndefined();
      expect(await database.oauthTokenStore.findByRefreshTokenHash("refresh-2")).toMatchObject({
        tokenHash: "access-2",
      });

      // Expired refresh tokens are not rotatable.
      await database.oauthTokenStore.add({
        ...base,
        tokenHash: "access-3",
        refreshTokenHash: "refresh-3",
        refreshExpiresAt: now - 1_000,
      });
      expect(
        await database.oauthTokenStore.rotateRefreshToken("refresh-3", {
          ...base,
          tokenHash: "access-3b",
          refreshTokenHash: "refresh-3b",
        }),
      ).toBeUndefined();
      expect(await database.oauthTokenStore.findByAccessTokenHash("access-3b")).toBeUndefined();

      // Unknown hashes are not rotatable.
      expect(
        await database.oauthTokenStore.rotateRefreshToken("unknown", {
          ...base,
          tokenHash: "access-4",
          refreshTokenHash: "refresh-4",
        }),
      ).toBeUndefined();
      expect(await database.oauthTokenStore.findByAccessTokenHash("access-4")).toBeUndefined();
    } finally {
      database.close();
    }
  });

  it("deletes fully expired tokens but keeps refreshable ones", async () => {
    const database = new SqliteRuntimeDatabase(await createDatabasePath());
    try {
      const now = Date.now();
      await database.oauthTokenStore.add({
        tokenHash: "gone",
        clientId: "client-1",
        runtimeTokenId: "grant-1",
        scope: "mcp:access",
        issuedAt: new Date(now - 120_000).toISOString(),
        expiresAt: now - 60_000,
      });
      await database.oauthTokenStore.add({
        tokenHash: "kept",
        refreshTokenHash: "kept-refresh",
        clientId: "client-1",
        runtimeTokenId: "grant-1",
        scope: "mcp:access offline_access",
        issuedAt: new Date(now - 120_000).toISOString(),
        expiresAt: now - 60_000,
        refreshExpiresAt: now + 60_000,
      });
      // A consumed refresh token is swept on the same refreshExpiresAt
      // clock: once that passes it is cleaned up like any other row.
      await database.oauthTokenStore.add({
        tokenHash: "consumed",
        refreshTokenHash: "consumed-refresh",
        clientId: "client-1",
        runtimeTokenId: "grant-1",
        scope: "mcp:access offline_access",
        issuedAt: new Date(now - 120_000).toISOString(),
        expiresAt: now - 60_000,
        refreshExpiresAt: now - 1_000,
        refreshConsumedAt: now - 90_000,
      });
      await database.oauthTokenStore.deleteExpired(now);
      expect(await database.oauthTokenStore.findByAccessTokenHash("gone")).toBeUndefined();
      expect(await database.oauthTokenStore.findByAccessTokenHash("kept")).toBeDefined();
      expect(await database.oauthTokenStore.findByAccessTokenHash("consumed")).toBeUndefined();
    } finally {
      database.close();
    }
  });
});

describe("SqliteOAuthSigningKeyStore", () => {
  it("generates an ES256 key on first active() and persists it", async () => {
    const path = await createDatabasePath();
    const first = new SqliteRuntimeDatabase(path);
    let kid: string;
    try {
      const key = await first.oauthSigningKeyStore.active();
      kid = key.kid;
      expect(kid).toEqual(expect.any(String));
      expect(key.privateKeyJwk.crv).toBe("P-256");
      expect(key.privateKeyJwk.kty).toBe("EC");
      expect(key.retiredAt).toBeUndefined();
      expect(await first.oauthSigningKeyStore.active()).toEqual(key);
      expect((await first.oauthSigningKeyStore.all()).map((k) => k.kid)).toEqual([kid]);
    } finally {
      first.close();
    }

    const second = new SqliteRuntimeDatabase(path);
    try {
      expect((await second.oauthSigningKeyStore.active()).kid).toBe(kid);
      await second.oauthSigningKeyStore.retire(kid);
      expect((await second.oauthSigningKeyStore.all()).length).toBe(0);
      const replacement = await second.oauthSigningKeyStore.active();
      expect(replacement.kid).not.toBe(kid);
    } finally {
      second.close();
    }
  });
});
