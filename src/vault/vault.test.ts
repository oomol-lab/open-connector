import type { AssetsBinding, R2BucketBinding, R2ObjectBinding } from "../server/cloudflare/cloudflare-bindings.ts";
import type { CloudflareEnv } from "../server/cloudflare/cloudflare-env.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { provider as vaultProvider } from "../providers/vault/definition.ts";
import { createCloudflareWorker } from "../server/cloudflare.ts";
import { SqliteD1Database } from "../server/storage/d1/test-database.ts";
import { toBase64Url } from "./vault-webauthn.ts";

const unusedR2: R2BucketBinding = {
  async put(): Promise<unknown> {
    throw new Error("Unexpected R2 put");
  },
  async get(): Promise<R2ObjectBinding | null> {
    throw new Error("Unexpected R2 get");
  },
  async delete(): Promise<void> {
    throw new Error("Unexpected R2 delete");
  },
  async list(): Promise<{ objects: { key: string }[]; truncated: boolean }> {
    throw new Error("Unexpected R2 list");
  },
};

function createVaultAssets(): AssetsBinding {
  const files: Record<string, unknown> = {
    "/catalog/index.json": { version: 1, providerCount: 1, chunks: ["apps-0000.json"] },
    "/catalog/apps-0000.json": [vaultProvider],
  };
  return {
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (!(pathname in files)) return new Response("not found", { status: 404 });
      return Response.json(files[pathname]);
    },
  };
}

function createExecutionContext() {
  return {
    waitUntil() {},
    passThroughOnException() {},
  };
}

interface TestHarness {
  db: SqliteD1Database;
  env: CloudflareEnv;
  adminRequest(
    path: string,
    init?: { method?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<Response>;
  runtimeRequest(
    path: string,
    token: string,
    init?: { method?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<Response>;
  createScopedToken(name: string, scope?: string): Promise<string>;
}

function createHarness(envOverrides: Partial<CloudflareEnv> = {}): TestHarness {
  const worker = createCloudflareWorker();
  const db = new SqliteD1Database();
  const origin = "https://vault-worker.example.com";
  const env: CloudflareEnv = {
    DB: db,
    TRANSIT_FILES: unusedR2,
    ASSETS: createVaultAssets(),
    OOMOL_CONNECT_ADMIN_TOKEN: "test-admin-secret",
    OOMOL_CONNECT_RUNTIME_TOKEN: "test-static-runtime-token",
    OOMOL_CONNECT_VAULT_MASTER_KEY: "cf-vault-master-key-strong-secret-2026",
    ...envOverrides,
  };

  const send = (
    path: string,
    token: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response> =>
    worker.fetch(
      new Request(`${origin}${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...init.headers,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
      env,
      createExecutionContext(),
    );

  return {
    db,
    env,
    adminRequest: (path, init) => send(path, "test-admin-secret", init),
    runtimeRequest: (path, token, init) => send(path, token, init),
    async createScopedToken(name: string, scope?: string): Promise<string> {
      const response = await send("/api/runtime-tokens", "test-admin-secret", {
        method: "POST",
        body: {
          name,
          ...(scope === undefined ? {} : { scope }),
          allowedActions: [],
          blockedActions: [],
          allowedProxies: [],
          allowedConnections: [],
        },
      });
      expect(response.status).toBe(200);
      const data = (await response.json()) as { token: string };
      return data.token;
    },
  };
}

describe("Cloudflare Vault + External Adapters (security & integration)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("enforces strict personal vs work scope isolation (403 cross-scope, scoped list_keys, fail-closed unscoped)", async () => {
    const h = createHarness();
    try {
      const personalToken = await h.createScopedToken("gambo-personal", "personal");
      const workToken = await h.createScopedToken("work-agent", "work");
      const unscopedToken = await h.createScopedToken("unscoped-agent");
      const otherScopeToken = await h.createScopedToken("staging-agent", "staging");

      const personalSecret = "sk-personal-openai-99887766abcd";
      const workSecret = "sk-work-stripe-live-11223344wxyz";
      const sharedPersonalSecret = "personal-shared-token-1111aaaa";
      const sharedWorkSecret = "work-shared-token-2222bbbb";

      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: { scope: "personal", name: "OPENAI_API_KEY", value: personalSecret, description: "Personal LLM key" },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: { scope: "work", name: "STRIPE_LIVE_KEY", value: workSecret, description: "Production Stripe" },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: { scope: "personal", name: "SHARED_TOKEN", value: sharedPersonalSecret },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: { scope: "work", name: "SHARED_TOKEN", value: sharedWorkSecret },
          })
        ).status,
      ).toBe(200);

      // Personal caller requesting work key MUST receive HTTP 403.
      const crossRead = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "STRIPE_LIVE_KEY", scope: "work" } },
      });
      expect(crossRead.status).toBe(403);
      expect((await crossRead.json()).errorCode).toBe("vault_scope_forbidden");

      // Personal caller listing work scope MUST receive HTTP 403.
      const crossList = await h.runtimeRequest("/v1/actions/vault.list_keys", personalToken, {
        body: { input: { scope: "work" } },
      });
      expect(crossList.status).toBe(403);
      expect((await crossList.json()).errorCode).toBe("vault_scope_forbidden");

      // Personal caller listing without explicit scope sees ONLY personal keys and ZERO plaintext.
      const personalListRes = await h.runtimeRequest("/v1/actions/vault.list_keys", personalToken, {
        body: { input: {} },
      });
      expect(personalListRes.status).toBe(200);
      const personalListText = await personalListRes.text();
      expect(personalListText).not.toContain(personalSecret);
      expect(personalListText).not.toContain(workSecret);
      expect(personalListText).not.toContain("STRIPE_LIVE_KEY");
      const personalList = JSON.parse(personalListText) as {
        data: { scope: string; keys: Array<{ name: string; scope: string; provider: string; hint: string }> };
      };
      expect(personalList.data.scope).toBe("personal");
      expect(personalList.data.keys.map((k) => k.name)).toEqual(["OPENAI_API_KEY", "SHARED_TOKEN"]);
      expect(personalList.data.keys.every((k) => k.scope === "personal" && k.provider === "cloudflare_vault")).toBe(
        true,
      );
      expect(personalList.data.keys.find((k) => k.name === "OPENAI_API_KEY")?.hint).toBe("••••abcd");

      // Personal caller requesting a work-only key without scope looks only in personal -> 404 (no leak).
      const implicitCross = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "STRIPE_LIVE_KEY" } },
      });
      expect(implicitCross.status).toBe(404);
      expect((await implicitCross.json()).errorCode).toBe("vault_secret_not_found");

      // Personal caller requesting SHARED_TOKEN gets only personal copy; work caller gets only work copy.
      const personalShared = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "SHARED_TOKEN" } },
      });
      expect(personalShared.status).toBe(200);
      expect((await personalShared.json()).data).toMatchObject({
        name: "SHARED_TOKEN",
        scope: "personal",
        value: sharedPersonalSecret,
        provider: "cloudflare_vault",
      });

      const workShared = await h.runtimeRequest("/v1/actions/vault.get_secret", workToken, {
        body: { input: { name: "SHARED_TOKEN" } },
      });
      expect(workShared.status).toBe(200);
      expect((await workShared.json()).data).toMatchObject({
        name: "SHARED_TOKEN",
        scope: "work",
        value: sharedWorkSecret,
        provider: "cloudflare_vault",
      });

      // Work caller requesting personal scope MUST receive HTTP 403.
      const workCross = await h.runtimeRequest("/v1/actions/vault.get_secret", workToken, {
        body: { input: { name: "OPENAI_API_KEY", scope: "personal" } },
      });
      expect(workCross.status).toBe(403);

      // Unscoped token, unknown-scope token, and static runtime token fail closed with 403.
      for (const token of [unscopedToken, otherScopeToken, "test-static-runtime-token"]) {
        const res = await h.runtimeRequest("/v1/actions/vault.list_keys", token, { body: { input: {} } });
        expect(res.status).toBe(403);
      }
    } finally {
      h.db.close();
    }
  });

  it("sets Cache-Control: no-store and logs zero secret bytes in console, audit runs, or idempotency table", async () => {
    const h = createHarness();
    const secretValue = "sk-ultra-sensitive-secret-value-88776655zz99";
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const workToken = await h.createScopedToken("work-bot", "work");
      await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: { scope: "work", name: "PROD_SECRET", value: secretValue },
      });

      // Raw D1 row must store ciphertext, never plaintext.
      const rawRow = await h.db
        .prepare("select ciphertext, hint from vault_secrets where scope = ? and name = ?")
        .bind("work", "PROD_SECRET")
        .first<{ ciphertext: string; hint: string }>();
      expect(rawRow?.ciphertext.startsWith("vault:v1:")).toBe(true);
      expect(rawRow?.ciphertext).not.toContain(secretValue);
      expect(rawRow?.hint).toBe("••••zz99");

      // Admin list never leaks plaintext.
      const adminListRes = await h.adminRequest("/api/vault/keys");
      expect(adminListRes.status).toBe(200);
      expect(adminListRes.headers.get("cache-control")).toContain("no-store");
      expect(await adminListRes.text()).not.toContain(secretValue);

      // Fetch secret with Idempotency-Key header: must return secret with no-store and NEVER persist it.
      const secretRes = await h.runtimeRequest("/v1/actions/vault.get_secret", workToken, {
        body: { input: { name: "PROD_SECRET", scope: "work" } },
        headers: { "idempotency-key": "vault-read-idem-1" },
      });
      expect(secretRes.status).toBe(200);
      expect(secretRes.headers.get("cache-control")).toBe("no-store");
      expect(secretRes.headers.get("pragma")).toBe("no-cache");
      expect(secretRes.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
      expect((await secretRes.json()).data).toMatchObject({
        name: "PROD_SECRET",
        scope: "work",
        value: secretValue,
        provider: "cloudflare_vault",
        hint: "••••zz99",
      });

      // Zero secret bytes in run audit logs (DB and API).
      const runsRes = await h.adminRequest("/api/runs");
      expect(runsRes.status).toBe(200);
      const runsText = await runsRes.text();
      expect(runsText).not.toContain(secretValue);
      expect(runsText).toContain("[redacted]");

      // Zero secret bytes persisted in idempotency_records.
      const idemRows = await h.db.prepare("select response_value from idempotency_records").all();
      expect(idemRows.results.length).toBe(0);

      // Zero secret bytes emitted to console logs.
      const allLogs = [...infoSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
        .flat()
        .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
        .join("\n");
      expect(allLogs).not.toContain(secretValue);

      // Tampering test: copy work ciphertext into a personal row -> AAD mismatch rejects decryption!
      await h.db
        .prepare(
          `insert into vault_secrets (scope, name, ciphertext, hint, description, created_at, updated_at)
           values ('personal', 'PROD_SECRET', ?, '••••zz99', null, '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z')`,
        )
        .bind(rawRow!.ciphertext)
        .run();

      const personalToken = await h.createScopedToken("personal-bot", "personal");
      const tamperedRes = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "PROD_SECRET", scope: "personal" } },
      });
      expect(tamperedRes.status).toBe(500);
      const tamperedText = await tamperedRes.text();
      expect(tamperedText).not.toContain(secretValue);
      expect(JSON.parse(tamperedText).errorCode).toBe("vault_decryption_failed");
    } finally {
      h.db.close();
    }
  });

  it("routes work scope through Infisical and Doppler Cloud adapters via mocked fetch while preserving scope isolation", async () => {
    const h = createHarness();
    const infisicalToken = "st.infisical-work-token-9999xxxx";
    const infisicalSecret = "infisical-prod-db-secret-44556677abcd";
    const dopplerToken = "dp.st.prd.doppler-work-token-8888yyyy";
    const dopplerSecret = "doppler-prod-api-secret-11223344efgh";

    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const authHeader = new Headers(init?.headers).get("authorization");

      // Infisical endpoints
      if (url.origin === "https://us.infisical.com" && url.pathname === "/api/v3/secrets/raw") {
        expect(authHeader).toBe(`Bearer ${infisicalToken}`);
        expect(url.searchParams.get("workspaceId")).toBe("ws-work-123");
        expect(url.searchParams.get("environment")).toBe("prod");
        expect(url.searchParams.get("secretPath")).toBe("/backend");
        expect(url.searchParams.get("viewSecretValue")).toBe("false");
        return Response.json({
          secrets: [
            {
              secretKey: "PROD_DATABASE_URL",
              updatedAt: "2026-12-16T10:00:00.000Z",
              secretComment: "Primary DB",
            },
          ],
        });
      }
      if (url.origin === "https://us.infisical.com" && url.pathname === "/api/v3/secrets/raw/PROD_DATABASE_URL") {
        expect(authHeader).toBe(`Bearer ${infisicalToken}`);
        return Response.json({
          secret: {
            secretKey: "PROD_DATABASE_URL",
            secretValue: infisicalSecret,
            updatedAt: "2026-12-16T10:00:00.000Z",
          },
        });
      }

      // Doppler endpoints
      if (url.origin === "https://api.doppler.com" && url.pathname === "/v3/configs/config/secrets/names") {
        expect(authHeader).toBe(`Bearer ${dopplerToken}`);
        expect(url.searchParams.get("project")).toBe("corp-core");
        expect(url.searchParams.get("config")).toBe("prd");
        return Response.json({ names: ["STRIPE_WEBHOOK_SECRET"] });
      }
      if (url.origin === "https://api.doppler.com" && url.pathname === "/v3/configs/config/secret") {
        expect(authHeader).toBe(`Bearer ${dopplerToken}`);
        expect(url.searchParams.get("name")).toBe("STRIPE_WEBHOOK_SECRET");
        return Response.json({
          name: "STRIPE_WEBHOOK_SECRET",
          value: { raw: "${BASE_SECRET}", computed: dopplerSecret },
        });
      }

      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    try {
      const personalToken = await h.createScopedToken("gambo-personal", "personal");
      const workToken = await h.createScopedToken("work-agent", "work");

      // Reject non-HTTPS and SSRF metadata URLs when configuring upstream adapters.
      const badHttp = await h.adminRequest("/api/vault/upstreams/work", {
        method: "PUT",
        body: {
          provider: "infisical",
          serviceToken: infisicalToken,
          workspaceId: "ws-work-123",
          environment: "prod",
          baseUrl: "http://us.infisical.com",
        },
      });
      expect(badHttp.status).toBe(400);

      const badSsrf = await h.adminRequest("/api/vault/upstreams/work", {
        method: "PUT",
        body: {
          provider: "doppler",
          serviceToken: dopplerToken,
          baseUrl: "https://169.254.169.254",
        },
      });
      expect(badSsrf.status).toBe(400);

      // 1. Configure Infisical on work scope.
      const saveInfisical = await h.adminRequest("/api/vault/upstreams/work", {
        method: "PUT",
        body: {
          provider: "infisical",
          serviceToken: infisicalToken,
          workspaceId: "ws-work-123",
          environment: "prod",
          secretPath: "/backend",
        },
      });
      expect(saveInfisical.status).toBe(200);
      const saveInfisicalText = await saveInfisical.text();
      expect(saveInfisicalText).not.toContain(infisicalToken);
      expect(JSON.parse(saveInfisicalText).item).toMatchObject({
        scope: "work",
        provider: "infisical",
        tokenHint: "••••xxxx",
        workspaceId: "ws-work-123",
        environment: "prod",
        secretPath: "/backend",
      });

      // Test upstream connection endpoint.
      const testInfisical = await h.adminRequest("/api/vault/upstreams/work/test", { method: "POST", body: {} });
      expect(testInfisical.status).toBe(200);
      expect(await testInfisical.json()).toEqual({
        ok: true,
        scope: "work",
        provider: "infisical",
        keyCount: 1,
      });

      // Work caller lists & reads Infisical secret seamlessly.
      const workListInf = await h.runtimeRequest("/v1/actions/vault.list_keys", workToken, { body: { input: {} } });
      expect(workListInf.status).toBe(200);
      const workListInfText = await workListInf.text();
      expect(workListInfText).not.toContain(infisicalSecret);
      expect(workListInfText).not.toContain(infisicalToken);
      expect(JSON.parse(workListInfText).data.keys).toEqual([
        {
          name: "PROD_DATABASE_URL",
          scope: "work",
          folder: "",
          provider: "infisical",
          updated_at: "2026-12-16T10:00:00.000Z",
          hint: "••••",
          description: "Primary DB",
        },
      ]);

      const workGetInf = await h.runtimeRequest("/v1/actions/vault.get_secret", workToken, {
        body: { input: { name: "PROD_DATABASE_URL" } },
      });
      expect(workGetInf.status).toBe(200);
      expect(workGetInf.headers.get("cache-control")).toBe("no-store");
      expect((await workGetInf.json()).data).toMatchObject({
        name: "PROD_DATABASE_URL",
        scope: "work",
        value: infisicalSecret,
        provider: "infisical",
        hint: "••••abcd",
      });

      // Personal caller STILL receives 403 trying to reach work's Infisical keys.
      const personalCrossInf = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "PROD_DATABASE_URL", scope: "work" } },
      });
      expect(personalCrossInf.status).toBe(403);

      // 2. Switch work scope to Doppler Cloud.
      const saveDoppler = await h.adminRequest("/api/vault/upstreams/work", {
        method: "PUT",
        body: {
          provider: "doppler",
          serviceToken: dopplerToken,
          project: "corp-core",
          config: "prd",
        },
      });
      expect(saveDoppler.status).toBe(200);
      expect(await saveDoppler.text()).not.toContain(dopplerToken);

      const workListDoppler = await h.runtimeRequest("/v1/actions/vault.list_keys", workToken, {
        body: { input: {} },
      });
      expect(workListDoppler.status).toBe(200);
      expect((await workListDoppler.json()).data.keys).toMatchObject([
        { name: "STRIPE_WEBHOOK_SECRET", scope: "work", provider: "doppler", hint: "••••" },
      ]);

      const workGetDoppler = await h.runtimeRequest("/v1/actions/vault.get_secret", workToken, {
        body: { input: { name: "STRIPE_WEBHOOK_SECRET" } },
      });
      expect(workGetDoppler.status).toBe(200);
      expect((await workGetDoppler.json()).data).toMatchObject({
        name: "STRIPE_WEBHOOK_SECRET",
        scope: "work",
        value: dopplerSecret,
        provider: "doppler",
        hint: "••••efgh",
      });

      // Disconnect upstream -> reverts to built-in Cloudflare Vault cleanly.
      const removeUpstream = await h.adminRequest("/api/vault/upstreams/work", { method: "DELETE" });
      expect(removeUpstream.status).toBe(200);
      const upstreamsAfter = (await (await h.adminRequest("/api/vault/upstreams")).json()) as { items: unknown[] };
      expect(upstreamsAfter.items).toEqual([]);
    } finally {
      h.db.close();
    }
  });

  it("fails closed with 503 when no encryption key is configured and falls back to OOMOL_CONNECT_ENCRYPTION_KEY", async () => {
    const unencrypted = createHarness({
      OOMOL_CONNECT_VAULT_MASTER_KEY: undefined,
      OOMOL_CONNECT_ENCRYPTION_KEY: undefined,
    });
    try {
      const status = (await (await unencrypted.adminRequest("/api/vault/status")).json()) as {
        encryptionConfigured: boolean;
        keySource: string;
      };
      expect(status.encryptionConfigured).toBe(false);
      expect(status.keySource).toBe("none");

      const putAttempt = await unencrypted.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: { scope: "personal", name: "SHOULD_FAIL", value: "plaintext-never-stored" },
      });
      expect(putAttempt.status).toBe(503);
    } finally {
      unencrypted.db.close();
    }

    const fallback = createHarness({
      OOMOL_CONNECT_VAULT_MASTER_KEY: undefined,
      OOMOL_CONNECT_ENCRYPTION_KEY: "shared-open-connector-encryption-key",
    });
    try {
      const status = (await (await fallback.adminRequest("/api/vault/status")).json()) as {
        encryptionConfigured: boolean;
        keySource: string;
      };
      expect(status.encryptionConfigured).toBe(true);
      expect(status.keySource).toBe("encryption_key");

      const token = await fallback.createScopedToken("personal-fallback", "personal");
      expect(
        (
          await fallback.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: { scope: "personal", name: "FALLBACK_KEY", value: "secret-via-shared-key-1234" },
          })
        ).status,
      ).toBe(200);
      const fetched = await fallback.runtimeRequest("/v1/actions/vault.get_secret", token, {
        body: { input: { name: "FALLBACK_KEY" } },
      });
      expect(fetched.status).toBe(200);
      expect((await fetched.json()).data.value).toBe("secret-via-shared-key-1234");
    } finally {
      fallback.db.close();
    }
  });

  it("supports nested folders, subtree listing, and moving keys with folder-bound AAD re-encryption", async () => {
    const h = createHarness();
    try {
      const personalToken = await h.createScopedToken("gambo-personal", "personal");
      const workToken = await h.createScopedToken("work-agent", "work");

      // Invalid folder paths fail with 400.
      const badFolder = await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: { scope: "personal", name: "BAD_KEY", folder: "../escape", value: "secret-12345678" },
      });
      expect(badFolder.status).toBe(400);

      // Save keys across nested personal folders and a work folder.
      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: {
              scope: "personal",
              folder: "/finance/pft/",
              name: "SPLITWISE_API_KEY",
              value: "sw-personal-secret-1111aaaa",
              description: "Personal finance tracker Splitwise key",
            },
          })
        ).status,
      ).toBe(200);

      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: {
              scope: "personal",
              folder: "cloud/cloudflare",
              name: "CF_API_TOKEN",
              value: "cf-personal-secret-2222bbbb",
            },
          })
        ).status,
      ).toBe(200);

      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: {
              scope: "work",
              folder: "finance/billing",
              name: "STRIPE_LIVE_KEY",
              value: "sk_live_work_billing_3333cccc",
            },
          })
        ).status,
      ).toBe(200);

      // Subtree folder filtering via runtime action respects strict scope isolation.
      const financeListRes = await h.runtimeRequest("/v1/actions/vault.list_keys", personalToken, {
        body: { input: { folder: "finance" } },
      });
      expect(financeListRes.status).toBe(200);
      const financeList = (await financeListRes.json()).data as {
        scope: string;
        keys: Array<{ name: string; scope: string; folder: string }>;
      };
      expect(financeList.keys).toEqual([
        expect.objectContaining({ name: "SPLITWISE_API_KEY", scope: "personal", folder: "finance/pft" }),
      ]);

      // Work caller cannot list personal finance folder -> 403.
      const crossFolderRes = await h.runtimeRequest("/v1/actions/vault.list_keys", workToken, {
        body: { input: { scope: "personal", folder: "finance" } },
      });
      expect(crossFolderRes.status).toBe(403);

      // Snapshot raw ciphertext before moving key.
      const beforeMove = await h.db
        .prepare("select ciphertext, folder from vault_secrets where scope = ? and name = ?")
        .bind("personal", "CF_API_TOKEN")
        .first<{ ciphertext: string; folder: string }>();
      expect(beforeMove?.folder).toBe("cloud/cloudflare");

      // Move key to a new folder via PATCH: re-encrypts with fresh IV + destination folder AAD and decrypts cleanly.
      const moveRes = await h.adminRequest("/api/vault/keys/personal/CF_API_TOKEN", {
        method: "PATCH",
        body: { fromFolder: "cloud/cloudflare", folder: "infra/cloudflare/prod" },
      });
      expect(moveRes.status).toBe(200);
      expect(moveRes.headers.get("cache-control")).toBe("no-store");
      expect((await moveRes.json()).item).toMatchObject({
        name: "CF_API_TOKEN",
        scope: "personal",
        folder: "infra/cloudflare/prod",
      });

      const afterMove = await h.db
        .prepare("select ciphertext, folder from vault_secrets where scope = ? and name = ?")
        .bind("personal", "CF_API_TOKEN")
        .first<{ ciphertext: string; folder: string }>();
      expect(afterMove?.folder).toBe("infra/cloudflare/prod");
      expect(afterMove?.ciphertext).not.toBe(beforeMove?.ciphertext);

      // Rotating within the same folder updates that exact (scope, folder, name) row.
      const rotateRes = await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: {
          scope: "personal",
          folder: "infra/cloudflare/prod",
          name: "CF_API_TOKEN",
          value: "cf-personal-rotated-9999zzzz",
        },
      });
      expect(rotateRes.status).toBe(200);
      expect((await rotateRes.json()).item.folder).toBe("infra/cloudflare/prod");

      const secretRes = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "CF_API_TOKEN" } },
      });
      expect(secretRes.status).toBe(200);
      expect((await secretRes.json()).data).toMatchObject({
        name: "CF_API_TOKEN",
        scope: "personal",
        folder: "infra/cloudflare/prod",
        value: "cf-personal-rotated-9999zzzz",
      });
    } finally {
      h.db.close();
    }
  });

  it("supports per-folder namespace uniqueness for multi-env and multi-host keys, 409 conflict/ambiguity, and folder-AAD tamper rejection", async () => {
    const h = createHarness();
    try {
      const personalToken = await h.createScopedToken("gambo-personal", "personal");
      const workToken = await h.createScopedToken("work-agent", "work");

      // Multi-env: same service key name `DATABASE_URL` in dev and prod folders.
      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: {
              scope: "personal",
              folder: "apps/eatwhat/dev",
              name: "DATABASE_URL",
              value: "postgres://dev-user:dev-pass@db.dev.local/eatwhat",
              description: "EatWhat dev database",
            },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await h.adminRequest("/api/vault/keys", {
            method: "PUT",
            body: {
              scope: "personal",
              folder: "apps/eatwhat/prod",
              name: "DATABASE_URL",
              value: "postgres://prod-user:prod-pass@db.prod.neon.tech/eatwhat",
              description: "EatWhat prod database",
            },
          })
        ).status,
      ).toBe(200);

      // Multi-host: same service key name `BOARD_OWNER_KEY` across board hosts.
      for (const [host, secret] of [
        ["mba-ny", "board-key-mba-ny-1111"],
        ["mba-datax", "board-key-mba-datax-2222"],
        ["ny-pc", "board-key-ny-pc-3333"],
      ] as const) {
        expect(
          (
            await h.adminRequest("/api/vault/keys", {
              method: "PUT",
              body: {
                scope: "personal",
                folder: `board/hosts/${host}`,
                name: "BOARD_OWNER_KEY",
                value: secret,
              },
            })
          ).status,
        ).toBe(200);
      }

      // list_keys preserves ALL 5 keys across folders without collisions.
      const listRes = await h.runtimeRequest("/v1/actions/vault.list_keys", personalToken, { body: { input: {} } });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()).data as {
        keys: Array<{ folder: string; name: string }>;
      };
      expect(listed.keys.map((k) => `${k.folder}/${k.name}`)).toEqual([
        "apps/eatwhat/dev/DATABASE_URL",
        "apps/eatwhat/prod/DATABASE_URL",
        "board/hosts/mba-datax/BOARD_OWNER_KEY",
        "board/hosts/mba-ny/BOARD_OWNER_KEY",
        "board/hosts/ny-pc/BOARD_OWNER_KEY",
      ]);

      // Ambiguous get_secret without folder -> HTTP 409 vault_secret_ambiguous (lists folders, never values).
      const ambiguousGet = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "DATABASE_URL" } },
      });
      expect(ambiguousGet.status).toBe(409);
      const ambiguousBody = (await ambiguousGet.json()) as { errorCode: string; message: string };
      expect(ambiguousBody.errorCode).toBe("vault_secret_ambiguous");
      expect(ambiguousBody.message).toContain("apps/eatwhat/dev");
      expect(ambiguousBody.message).toContain("apps/eatwhat/prod");
      expect(ambiguousBody.message).not.toContain("prod-pass");

      // Explicit folder lookup returns exact env/host value.
      const prodDb = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { folder: "apps/eatwhat/prod", name: "DATABASE_URL" } },
      });
      expect(prodDb.status).toBe(200);
      expect(prodDb.headers.get("cache-control")).toBe("no-store");
      expect((await prodDb.json()).data).toMatchObject({
        folder: "apps/eatwhat/prod",
        name: "DATABASE_URL",
        value: "postgres://prod-user:prod-pass@db.prod.neon.tech/eatwhat",
      });

      // Shorthand `folder/name` path lookup works cleanly too.
      const dataxBoard = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { name: "board/hosts/mba-datax/BOARD_OWNER_KEY" } },
      });
      expect(dataxBoard.status).toBe(200);
      expect((await dataxBoard.json()).data).toMatchObject({
        folder: "board/hosts/mba-datax",
        name: "BOARD_OWNER_KEY",
        value: "board-key-mba-datax-2222",
      });

      // Work caller cannot read personal env/host folders -> 403.
      const crossScope = await h.runtimeRequest("/v1/actions/vault.get_secret", workToken, {
        body: { input: { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" } },
      });
      expect(crossScope.status).toBe(403);

      // Moving onto an occupied (scope, target_folder, name) returns 409 Conflict without overwriting.
      const conflictMove = await h.adminRequest("/api/vault/keys/personal/DATABASE_URL", {
        method: "PATCH",
        body: { fromFolder: "apps/eatwhat/dev", folder: "apps/eatwhat/prod" },
      });
      expect(conflictMove.status).toBe(409);
      expect((await conflictMove.json()).error.code).toBe("vault_secret_conflict");

      // Ambiguous DELETE without ?folder= fails closed with 409 instead of deleting an arbitrary env.
      const ambiguousDelete = await h.adminRequest("/api/vault/keys/personal/DATABASE_URL", { method: "DELETE" });
      expect(ambiguousDelete.status).toBe(409);

      // Targeted DELETE with ?folder= deletes ONLY dev, leaving prod intact.
      const deleteDev = await h.adminRequest(
        `/api/vault/keys/personal/DATABASE_URL?folder=${encodeURIComponent("apps/eatwhat/dev")}`,
        { method: "DELETE" },
      );
      expect(deleteDev.status).toBe(200);
      const prodStillThere = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { folder: "apps/eatwhat/prod", name: "DATABASE_URL" } },
      });
      expect(prodStillThere.status).toBe(200);
      expect((await prodStillThere.json()).data.value).toBe("postgres://prod-user:prod-pass@db.prod.neon.tech/eatwhat");

      // Tampering test: copying mba-ny ciphertext into mba-datax row fails folder-bound AAD decryption!
      const nyRow = await h.db
        .prepare("select ciphertext from vault_secrets where scope = ? and folder = ? and name = ?")
        .bind("personal", "board/hosts/mba-ny", "BOARD_OWNER_KEY")
        .first<{ ciphertext: string }>();
      await h.db
        .prepare("update vault_secrets set ciphertext = ? where scope = ? and folder = ? and name = ?")
        .bind(nyRow!.ciphertext, "personal", "board/hosts/mba-datax", "BOARD_OWNER_KEY")
        .run();

      const tamperedFolderRead = await h.runtimeRequest("/v1/actions/vault.get_secret", personalToken, {
        body: { input: { folder: "board/hosts/mba-datax", name: "BOARD_OWNER_KEY" } },
      });
      expect(tamperedFolderRead.status).toBe(500);
      expect((await tamperedFolderRead.json()).errorCode).toBe("vault_decryption_failed");
    } finally {
      h.db.close();
    }
  });

  it("reveals decrypted secret on demand via admin-only POST /api/vault/keys/reveal with no-store, rejecting unauth & runtime tokens", async () => {
    const h = createHarness();
    const devSecret = "postgres://dev-admin-reveal-secret-1111";
    const prodSecret = "postgres://prod-admin-reveal-secret-9999";
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const personalToken = await h.createScopedToken("personal-runtime", "personal");
      const workToken = await h.createScopedToken("work-runtime", "work");

      await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: { scope: "personal", folder: "apps/eatwhat/dev", name: "DATABASE_URL", value: devSecret },
      });
      await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL", value: prodSecret },
      });

      // GET /api/vault/keys remains 100% metadata-only (zero plaintext).
      const listText = await (await h.adminRequest("/api/vault/keys")).text();
      expect(listText).not.toContain(devSecret);
      expect(listText).not.toContain(prodSecret);

      // Unauthenticated caller -> 401.
      const unauthRes = await createCloudflareWorker().fetch(
        new Request("https://vault-worker.example.com/api/vault/keys/reveal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" }),
        }),
        h.env,
        createExecutionContext(),
      );
      expect(unauthRes.status).toBe(401);

      // Runtime oct_ tokens (personal & work) -> rejected with 401 (strictly admin-only).
      for (const runtimeToken of [personalToken, workToken]) {
        const runtimeReveal = await h.runtimeRequest("/api/vault/keys/reveal", runtimeToken, {
          body: { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
        });
        expect(runtimeReveal.status).toBe(401);
        expect(await runtimeReveal.text()).not.toContain(prodSecret);
      }

      // Admin caller reveals exact (scope, folder, name) with strict no-store headers.
      const revealProd = await h.adminRequest("/api/vault/keys/reveal", {
        method: "POST",
        body: { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
      });
      expect(revealProd.status).toBe(200);
      expect(revealProd.headers.get("cache-control")).toBe("no-store");
      expect(revealProd.headers.get("pragma")).toBe("no-cache");
      expect(revealProd.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
      expect((await revealProd.json()).item).toMatchObject({
        scope: "personal",
        folder: "apps/eatwhat/prod",
        name: "DATABASE_URL",
        value: prodSecret,
        provider: "cloudflare_vault",
      });

      const revealDev = await h.adminRequest("/api/vault/keys/reveal", {
        method: "POST",
        body: { scope: "personal", folder: "apps/eatwhat/dev", name: "DATABASE_URL" },
      });
      expect(revealDev.status).toBe(200);
      expect((await revealDev.json()).item.value).toBe(devSecret);

      // Missing key -> 404.
      const missingRes = await h.adminRequest("/api/vault/keys/reveal", {
        method: "POST",
        body: { scope: "personal", folder: "apps/eatwhat/staging", name: "DATABASE_URL" },
      });
      expect(missingRes.status).toBe(404);

      // Zero secret bytes emitted to console logs.
      const allLogs = [...infoSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
        .flat()
        .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
        .join("\n");
      expect(allLogs).not.toContain(devSecret);
      expect(allLogs).not.toContain(prodSecret);
    } finally {
      infoSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      h.db.close();
    }
  });

  it("enforces Touch ID / Face ID WebAuthn lock for .env export & reveal with real ES256 crypto, replay/signCount guards, and duplicate checks", async () => {
    const h = createHarness();
    const rpId = "vault-worker.example.com";
    const origin = `https://${rpId}`;

    // Minimal CBOR encoder for test authenticator attestationObject & ES256 COSE key.
    const cborUint = (major: number, val: number): Uint8Array => {
      if (val < 24) return new Uint8Array([(major << 5) | val]);
      if (val < 256) return new Uint8Array([(major << 5) | 24, val]);
      return new Uint8Array([(major << 5) | 25, (val >> 8) & 0xff, val & 0xff]);
    };
    const cborInt = (val: number): Uint8Array => (val >= 0 ? cborUint(0, val) : cborUint(1, -1 - val));
    const cborBytes = (bytes: Uint8Array): Uint8Array => concatBytes(cborUint(2, bytes.byteLength), bytes);
    const cborText = (text: string): Uint8Array => {
      const encoded = new TextEncoder().encode(text);
      return concatBytes(cborUint(3, encoded.byteLength), encoded);
    };
    const cborMap = (entries: Array<[Uint8Array, Uint8Array]>): Uint8Array =>
      concatBytes(cborUint(5, entries.length), ...entries.flat());
    const concatBytes = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
      const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
      const out = new Uint8Array(new ArrayBuffer(total));
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.byteLength;
      }
      return out;
    };
    const p1363ToDer = (sig: Uint8Array): Uint8Array => {
      const encodeInt = (bytes: Uint8Array): Uint8Array => {
        let i = 0;
        while (i < bytes.byteLength - 1 && bytes[i] === 0) i += 1;
        let trimmed = bytes.subarray(i);
        if (trimmed[0]! & 0x80) trimmed = concatBytes(new Uint8Array([0]), trimmed);
        return concatBytes(new Uint8Array([0x02, trimmed.byteLength]), trimmed);
      };
      const r = encodeInt(sig.subarray(0, 32));
      const s = encodeInt(sig.subarray(32, 64));
      return concatBytes(new Uint8Array([0x30, r.byteLength + s.byteLength]), r, s);
    };
    const readCookiePair = (res: Response, name = "oomol_connect_vault_unlock"): string => {
      const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      const prefix = `${name}=`;
      for (const entry of cookies) {
        if (entry.startsWith(prefix)) {
          return entry.split(";")[0] ?? "";
        }
      }
      const match = (res.headers.get("set-cookie") ?? "").match(new RegExp(`${name}=[^;,\\s]+`));
      return match ? match[0] : "";
    };

    try {
      const personalToken = await h.createScopedToken("personal-runtime", "personal");
      await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: {
          scope: "personal",
          folder: "apps/eatwhat/dev",
          name: "DATABASE_URL",
          value: "postgres://dev:pass#1@localhost/eatwhat",
        },
      });
      await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: {
          scope: "personal",
          folder: "apps/eatwhat/prod",
          name: "DATABASE_URL",
          value: "postgres://prod:pass $2@db.neon.tech/eatwhat",
        },
      });
      await h.adminRequest("/api/vault/keys", {
        method: "PUT",
        body: {
          scope: "personal",
          folder: "apps/eatwhat/prod",
          name: "MULTILINE_CERT",
          value: "line1\nline2",
        },
      });

      // Runtime oct_ token rejected with 401 on export & webauthn routes.
      expect(
        (
          await h.runtimeRequest("/api/vault/keys/export", personalToken, {
            body: { items: [{ scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" }] },
          })
        ).status,
      ).toBe(401);
      expect((await h.runtimeRequest("/api/vault/webauthn/status", personalToken, { method: "GET" })).status).toBe(401);

      // Export BEFORE registering a Touch ID / Face ID passkey -> 428 vault_biometric_setup_required.
      const preSetupExport = await h.adminRequest("/api/vault/keys/export", {
        method: "POST",
        body: { items: [{ scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" }] },
      });
      expect(preSetupExport.status).toBe(428);
      expect((await preSetupExport.json()).error.code).toBe("vault_biometric_setup_required");

      // 1. Register a real ES256 P-256 platform authenticator.
      const regOptsRes = await h.adminRequest("/api/vault/webauthn/register/options", { method: "POST", body: {} });
      expect(regOptsRes.status).toBe(200);
      const { options: regOpts } = (await regOptsRes.json()) as {
        options: { challenge: string; rp: { id: string } };
      };
      expect(regOpts.rp.id).toBe(rpId);

      const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ])) as CryptoKeyPair;
      const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
      const xBytes = new Uint8Array(Buffer.from(publicJwk.x!, "base64url"));
      const yBytes = new Uint8Array(Buffer.from(publicJwk.y!, "base64url"));
      const coseKey = cborMap([
        [cborInt(1), cborInt(2)], // kty: EC2
        [cborInt(3), cborInt(-7)], // alg: ES256
        [cborInt(-1), cborInt(1)], // crv: P-256
        [cborInt(-2), cborBytes(xBytes)],
        [cborInt(-3), cborBytes(yBytes)],
      ]);

      const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)));
      const credIdBytes = crypto.getRandomValues(new Uint8Array(32));
      const credId = toBase64Url(credIdBytes);
      const regAuthData = concatBytes(
        rpIdHash,
        new Uint8Array([0x01 | 0x04 | 0x40]), // UP + UV + AT
        new Uint8Array([0, 0, 0, 1]), // initial signCount = 1
        new Uint8Array(16), // aaguid
        new Uint8Array([0, credIdBytes.byteLength]),
        credIdBytes,
        coseKey,
      );
      const attestationObject = cborMap([
        [cborText("fmt"), cborText("none")],
        [cborText("attStmt"), cborMap([])],
        [cborText("authData"), cborBytes(regAuthData)],
      ]);
      const regClientData = toBase64Url(
        new TextEncoder().encode(JSON.stringify({ type: "webauthn.create", challenge: regOpts.challenge, origin })),
      );

      const regVerifyRes = await h.adminRequest("/api/vault/webauthn/register/verify", {
        method: "POST",
        body: {
          rawId: credId,
          label: "MacBook Touch ID",
          transports: ["internal"],
          response: {
            clientDataJSON: regClientData,
            attestationObject: toBase64Url(attestationObject),
          },
        },
      });
      expect(regVerifyRes.status).toBe(200);
      expect(regVerifyRes.headers.get("set-cookie")).toContain("oomol_connect_vault_unlock=");
      expect(regVerifyRes.headers.get("set-cookie")).toContain("HttpOnly");

      // Replaying the same registration challenge MUST fail.
      const replayReg = await h.adminRequest("/api/vault/webauthn/register/verify", {
        method: "POST",
        body: {
          rawId: credId,
          response: { clientDataJSON: regClientData, attestationObject: toBase64Url(attestationObject) },
        },
      });
      expect(replayReg.status).toBe(400);

      // 2. Without the unlock cookie, both export AND reveal are locked -> 428 vault_biometric_required!
      const lockedExport = await h.adminRequest("/api/vault/keys/export", {
        method: "POST",
        body: { items: [{ scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" }] },
      });
      expect(lockedExport.status).toBe(428);
      expect((await lockedExport.json()).error.code).toBe("vault_biometric_required");

      const lockedReveal = await h.adminRequest("/api/vault/keys/reveal", {
        method: "POST",
        body: { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
      });
      expect(lockedReveal.status).toBe(428);

      // 3. Authenticate with real ES256 DER signature (signCount = 2 > 1).
      const buildAssertion = async (challenge: string, signCount: number, flags = 0x01 | 0x04) => {
        const clientDataBytes = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge, origin }));
        const clientDataHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataBytes));
        const countBytes = new Uint8Array(4);
        new DataView(countBytes.buffer).setUint32(0, signCount, false);
        const authData = concatBytes(rpIdHash, new Uint8Array([flags]), countBytes);
        const signed = concatBytes(authData, clientDataHash);
        const rawSig = new Uint8Array(
          await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keyPair.privateKey, signed),
        );
        return {
          clientDataJSON: toBase64Url(clientDataBytes),
          authenticatorData: toBase64Url(authData),
          signature: toBase64Url(p1363ToDer(rawSig)),
        };
      };

      const authOptsRes = await h.adminRequest("/api/vault/webauthn/authenticate/options", {
        method: "POST",
        body: {},
      });
      expect(authOptsRes.status).toBe(200);
      const { options: authOpts } = (await authOptsRes.json()) as { options: { challenge: string } };
      const validAssertion = await buildAssertion(authOpts.challenge, 2);

      const authVerifyRes = await h.adminRequest("/api/vault/webauthn/authenticate/verify", {
        method: "POST",
        body: { id: credId, rawId: credId, response: validAssertion },
      });
      expect(authVerifyRes.status).toBe(200);
      const unlockCookie = readCookiePair(authVerifyRes);
      expect(unlockCookie).toContain("oomol_connect_vault_unlock=");

      // Challenge replay fails.
      const replayAuth = await h.adminRequest("/api/vault/webauthn/authenticate/verify", {
        method: "POST",
        body: { id: credId, rawId: credId, response: validAssertion },
      });
      expect(replayAuth.status).toBe(400);

      // Stale signCount (2 <= 2) rejected as potential clone/replay!
      const staleOpts = (await (
        await h.adminRequest("/api/vault/webauthn/authenticate/options", { method: "POST", body: {} })
      ).json()) as { options: { challenge: string } };
      const staleAssertion = await buildAssertion(staleOpts.options.challenge, 2);
      const staleRes = await h.adminRequest("/api/vault/webauthn/authenticate/verify", {
        method: "POST",
        body: { id: credId, rawId: credId, response: staleAssertion },
      });
      expect(staleRes.status).toBe(403);

      // 4. With valid unlock cookie: duplicate key names return 409 unless allowDuplicates: true!
      const dupExport = await h.adminRequest("/api/vault/keys/export", {
        method: "POST",
        headers: { cookie: unlockCookie },
        body: {
          items: [
            { scope: "personal", folder: "apps/eatwhat/dev", name: "DATABASE_URL" },
            { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
          ],
        },
      });
      expect(dupExport.status).toBe(409);
      expect((await dupExport.json()).error.code).toBe("vault_export_duplicate_names");

      // Clean single-folder export succeeds with escaped .env & no-store headers!
      const okExport = await h.adminRequest("/api/vault/keys/export", {
        method: "POST",
        headers: { cookie: unlockCookie },
        body: {
          items: [
            { scope: "personal", folder: "apps/eatwhat/prod", name: "DATABASE_URL" },
            { scope: "personal", folder: "apps/eatwhat/prod", name: "MULTILINE_CERT" },
          ],
        },
      });
      expect(okExport.status).toBe(200);
      expect(okExport.headers.get("cache-control")).toBe("no-store");
      const exported = (await okExport.json()) as { content: string; filename: string; count: number };
      expect(exported.count).toBe(2);
      expect(exported.filename).toBe("apps-eatwhat-prod.env");
      expect(exported.content).toBe(
        'DATABASE_URL="postgres://prod:pass \\$2@db.neon.tech/eatwhat"\nMULTILINE_CERT="line1\\nline2"\n',
      );

      // Reveal also succeeds with the same unlock cookie.
      const unlockedReveal = await h.adminRequest("/api/vault/keys/reveal", {
        method: "POST",
        headers: { cookie: unlockCookie },
        body: { scope: "personal", folder: "apps/eatwhat/prod", name: "MULTILINE_CERT" },
      });
      expect(unlockedReveal.status).toBe(200);
      expect((await unlockedReveal.json()).item.value).toBe("line1\nline2");

      // Explicit lock clears the unlock cookie.
      const lockRes = await h.adminRequest("/api/vault/webauthn/lock", {
        method: "POST",
        headers: { cookie: unlockCookie },
        body: {},
      });
      expect(lockRes.status).toBe(200);
      expect(lockRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");

      // Deleting the credential clears lock and removes device.
      const delCred = await h.adminRequest(`/api/vault/webauthn/credentials/${encodeURIComponent(credId)}`, {
        method: "DELETE",
        headers: { cookie: unlockCookie },
      });
      expect(delCred.status).toBe(200);
      const statusAfter = (await (await h.adminRequest("/api/vault/webauthn/status")).json()) as {
        configured: boolean;
        credentials: unknown[];
      };
      expect(statusAfter.configured).toBe(false);
      expect(statusAfter.credentials).toHaveLength(0);
    } finally {
      h.db.close();
    }
  });
});
