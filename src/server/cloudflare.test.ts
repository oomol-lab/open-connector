import type { CustomProvider } from "../provider.ts";
import type { CloudflareExecutionContext } from "./cloudflare.ts";
import type {
  AssetsBinding,
  D1DatabaseBinding,
  D1PreparedStatementBinding,
  KVNamespaceBinding,
  R2BucketBinding,
  R2ObjectBinding,
} from "./cloudflare/cloudflare-bindings.ts";
import type { CloudflareEnv } from "./cloudflare/cloudflare-env.ts";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { s as schema } from "../core/json-schema.ts";
import { defineProviderAction } from "../core/provider-definition.ts";
import { getProviderNetworkPolicy } from "../core/provider-network-policy.ts";
import { MarketplaceService } from "../marketplace/marketplace-service.ts";
import worker, { createCloudflareWorker } from "./cloudflare.ts";
import { createWorkerSecretCodec } from "./secrets/worker-secret-codec.ts";
import { D1RuntimeDatabase } from "./storage/d1/runtime-store.ts";
import { SqliteD1Database } from "./storage/d1/test-database.ts";

const provider = {
  service: "example",
  displayName: "Example",
  categories: ["Developer Tools"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  actions: [],
};

describe("cloudflare worker", () => {
  it("keeps MCP output modes separate in the application cache", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const binding = new SqliteD1Database();
    const env = { ...createEnv(), DB: binding, OOMOL_CONNECT_RUNTIME_TOKEN: "test-mcp-token" };
    try {
      for (const outputMode of [undefined, "compact", "compatible"]) {
        const client = new Client({ name: "worker-mcp-test", version: "0.0.0" });
        try {
          await client.connect(
            new StreamableHTTPClientTransport(new URL("https://mcp-output.example.com/mcp"), {
              fetch: (input, init) =>
                worker.fetch(
                  new Request(input, init),
                  { ...env, OOMOL_CONNECT_MCP_OUTPUT_MODE: outputMode },
                  createExecutionContext(),
                ),
              requestInit: { headers: { authorization: "Bearer test-mcp-token" } },
            }),
          );
          const result = await client.callTool({ name: "list_apps", arguments: {} });
          expect(result.structuredContent).toMatchObject({ ok: true, data: [] });
          expect(result.content).toEqual([
            {
              type: "text",
              text:
                outputMode === "compact"
                  ? "The complete result is available in structuredContent."
                  : JSON.stringify(result.structuredContent),
            },
          ]);
        } finally {
          await client.close();
        }
      }
    } finally {
      binding.close();
    }
  });

  it("does not reuse an application with a different network policy", async () => {
    const policies: unknown[] = [];
    vi.spyOn(MarketplaceService.prototype, "initialize").mockImplementation(async () => {
      policies.push(getProviderNetworkPolicy());
    });
    const env = createEnv();
    const fetchHealth = (network: Partial<CloudflareEnv>) =>
      worker.fetch(
        new Request("https://network-policy.example.com/health"),
        { ...env, ...network },
        createExecutionContext(),
      );
    await fetchHealth({ OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK: "true" });
    await fetchHealth({ OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK: "false" });
    await fetchHealth({
      OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK: "false",
      OOMOL_CONNECT_EGRESS_TRUSTED_HOSTS: "api.example.com",
    });
    const response = await fetchHealth({
      OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK: "false",
      OOMOL_CONNECT_EGRESS_TRUSTED_HOSTS: "api.example.com",
    });
    expect(response.status).toBe(200);
    expect(policies).toEqual([
      { allowPrivateNetwork: true, trustedHosts: [] },
      { allowPrivateNetwork: false, trustedHosts: [] },
      { allowPrivateNetwork: false, trustedHosts: ["api.example.com"] },
    ]);
  });

  it("waits on the boot promise so an interrupted cold start cannot orphan it", async () => {
    const env = createEnv();
    const bootPromises: Promise<unknown>[] = [];
    const ctx: Parameters<typeof worker.fetch>[2] = {
      waitUntil: (promise) => {
        bootPromises.push(promise);
      },
      passThroughOnException() {},
    };
    const response = await worker.fetch(new Request("https://boot-wait.example.com/health"), env, ctx);
    expect(response.status).toBe(200);
    expect(bootPromises).toHaveLength(1);
    // The waited promise is the memoized boot promise itself, so the creating invocation stays alive
    // until the application exists and the isolate-level cache slot can never hold a dead promise.
    await expect(Promise.resolve(bootPromises[0])).resolves.toMatchObject({ app: expect.anything() });
  });

  it("keeps both OAuth handler initialization and runtime boot alive with OAUTH_KV", async () => {
    // Node cannot import the provider's cloudflare:workers dependency. Forward normal routes as the provider does.
    vi.doMock("@cloudflare/workers-oauth-provider", () => ({
      default: class {
        fetch: typeof worker.fetch;
        constructor({ defaultHandler }: { defaultHandler: Pick<typeof worker, "fetch"> }) {
          this.fetch = defaultHandler.fetch;
        }
      },
    }));
    try {
      const origin = "https://oauth-boot.example.com";
      const env = {
        ...createEnv(),
        OAUTH_KV: new MemoryKVNamespace(),
        OOMOL_CONNECT_ORIGIN: origin,
        OOMOL_CONNECT_ENCRYPTION_KEY: "test-encryption-key",
        OOMOL_CONNECT_ADMIN_TOKEN: "test-admin",
      };
      const pending: Promise<unknown>[] = [];
      const response = await createCloudflareWorker().fetch(new Request(origin + "/health"), env, {
        ...createExecutionContext(),
        waitUntil: (promise) => pending.push(promise),
      });
      expect(response.status).toBe(200);
      expect(await Promise.all(pending)).toMatchObject([{ fetch: expect.any(Function) }, { app: expect.anything() }]);
    } finally {
      vi.doUnmock("@cloudflare/workers-oauth-provider");
    }
  });

  it("boots and serves repeat requests when called without an execution context", async () => {
    const env = createEnv();
    const noContext = undefined as unknown as CloudflareExecutionContext;
    const first = await worker.fetch(new Request("https://no-ctx-boot.example.com/health"), env, noContext);
    expect(first.status).toBe(200);
    const second = await worker.fetch(new Request("https://no-ctx-boot.example.com/health"), env, noContext);
    expect(second.status).toBe(200);
  });

  it.each(["", " ", "\t\n"])(
    "fails closed for an empty or whitespace administrator token with OAuth enabled (%j)",
    async (adminToken) => {
      const env: CloudflareEnv = {
        ...createEnv(),
        OAUTH_KV: new MemoryKVNamespace(),
        OOMOL_CONNECT_ORIGIN: "https://connect.example.com",
        OOMOL_CONNECT_ENCRYPTION_KEY: "test-encryption-key",
        OOMOL_CONNECT_ADMIN_TOKEN: adminToken,
      };
      const response = await worker.fetch(
        new Request("https://connect.example.com/oauth/mcp/authorize"),
        env,
        createExecutionContext(),
      );
      expect(response.status).toBe(503);
    },
  );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deduplicates concurrent app creation and retries after a transient catalog failure", async () => {
    // The app and catalog caches live in module state, so this test needs an isolate of its own:
    // the shared `worker` above has already cached a healthy catalog. The reimported copy also
    // gets a fresh `guarded-fetch` module, which `vitest.setup.ts` no longer holds off real DNS —
    // keep this instance on local routes that perform no provider egress.
    vi.resetModules();
    const { default: isolatedWorker } = await import("./cloudflare.ts");
    const fallback = memoryAssets(chunkedCatalog());
    let indexAttempts = 0;
    const assets: AssetsBinding = {
      async fetch(request) {
        if (new URL(request.url).pathname === "/catalog/index.json" && ++indexAttempts === 1) {
          return new Response("upstream", { status: 500 });
        }
        return fallback.fetch(request);
      },
    };
    const env: CloudflareEnv = {
      DB: new EmptyMarketplaceD1Database(),
      TRANSIT_FILES: new UnusedR2Bucket(),
      ASSETS: assets,
    };
    const request = (): Request => new Request("https://catalog-retry.example.com/api/auth/session");
    const failures = await Promise.allSettled([
      isolatedWorker.fetch(request(), env, createExecutionContext()),
      isolatedWorker.fetch(request(), env, createExecutionContext()),
    ]);

    for (const failure of failures) {
      expect(failure).toMatchObject({
        status: "rejected",
        reason: {
          message: "Cloudflare asset catalog request failed: /catalog/index.json returned 500",
        },
      });
    }
    expect(indexAttempts).toBe(1);

    const response = await isolatedWorker.fetch(request(), env, createExecutionContext());
    expect(response.status).toBe(200);
    expect(indexAttempts).toBe(2);
  });

  it("rejects SaaS configuration when the origin comes only from the request URL", async () => {
    const env = { ...createEnv(), OOMOL_CONNECT_ENCRYPTION_KEY: "saas-origin-test" };
    const response = await worker.fetch(
      new Request("https://untrusted-request.example/api/oauth/managed-project", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ baseUrl: "https://saas.example", projectApiKey: "project-secret" }),
      }),
      env,
      createExecutionContext(),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "oauth_source_configuration_error" } });
  });

  it("writes connection logs to console", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const response = await worker.fetch(
      new Request("https://connect.example.com/api/connections/example", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authType: "no_auth",
          connectionName: "work",
          values: {
            apiKey: "unused-secret",
          },
        }),
      }),
      createEnv(),
      createExecutionContext(),
    );

    expect(response.status).toBe(200);
    expect(info).toHaveBeenCalledWith(
      "connection started",
      expect.objectContaining({
        service: "example",
        authType: "no_auth",
        connectionName: "work",
      }),
    );
    expect(info).toHaveBeenCalledWith(
      "connection completed",
      expect.objectContaining({
        service: "example",
        authType: "no_auth",
        connectionName: "work",
      }),
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain("unused-secret");
  });

  it("leaves dashboard JSON uncompressed for edge compression", async () => {
    const response = await worker.fetch(
      new Request("https://compression.example.com/api/auth/session", {
        headers: { "accept-encoding": "gzip" },
      }),
      createEnv(),
      createExecutionContext(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-encoding")).toBeNull();
    await expect(response.json()).resolves.toEqual({
      adminAuthConfigured: false,
      authenticated: true,
    });
  });

  it("selects the KV backend and round-trips a file when TRANSIT_FILES_BACKEND is kv", async () => {
    const namespace = new MemoryKVNamespace();
    // A distinct host keeps this out of the R2 test's cached app instance.
    const origin = "https://kv.example.com";
    const env: CloudflareEnv = {
      DB: new EmptyMarketplaceD1Database(),
      TRANSIT_FILES: namespace,
      TRANSIT_FILES_BACKEND: "kv",
      ASSETS: memoryAssets(chunkedCatalog()),
    };

    const form = new FormData();
    form.set("file", new File(["kv-payload"], "note.txt", { type: "text/plain" }));
    const uploadResponse = await worker.fetch(
      new Request(`${origin}/api/files`, { method: "POST", body: form }),
      env,
      createExecutionContext(),
    );
    expect(uploadResponse.status).toBe(200);
    const upload = (await uploadResponse.json()) as { fileId: string };
    expect(upload.fileId).toMatch(/^[a-f0-9]{32}\.txt$/);

    // Only KVTransitFileService writes an expirationTtl; its presence proves the KV
    // backend (not R2) was selected end-to-end from the TRANSIT_FILES_BACKEND flag.
    expect(namespace.entry(`transit/${upload.fileId}`)?.expirationTtl).toBe(86_400);

    const getResponse = await worker.fetch(
      new Request(`${origin}/api/files/${upload.fileId}`),
      env,
      createExecutionContext(),
    );
    expect(getResponse.status).toBe(200);
    await expect(getResponse.text()).resolves.toBe("kv-payload");
  });

  it("defaults to the R2 backend when TRANSIT_FILES_BACKEND is unset and round-trips a file", async () => {
    const bucket = new MemoryR2Bucket();
    // A distinct host keeps this out of the other tests' cached app instances.
    const origin = "https://r2.example.com";
    const env: CloudflareEnv = {
      DB: new EmptyMarketplaceD1Database(),
      TRANSIT_FILES: bucket,
      // TRANSIT_FILES_BACKEND intentionally omitted -> must fall back to R2.
      ASSETS: memoryAssets(chunkedCatalog()),
    };

    const form = new FormData();
    form.set("file", new File(["r2-payload"], "note.txt", { type: "text/plain" }));
    const uploadResponse = await worker.fetch(
      new Request(`${origin}/api/files`, { method: "POST", body: form }),
      env,
      createExecutionContext(),
    );
    expect(uploadResponse.status).toBe(200);
    const upload = (await uploadResponse.json()) as { fileId: string };
    expect(upload.fileId).toMatch(/^[a-f0-9]{32}\.txt$/);

    // Only R2TransitFileService writes httpMetadata.contentType (KV never does); its
    // presence proves the R2 backend was selected by default from an absent flag.
    expect(bucket.stored(`transit/${upload.fileId}`)?.httpMetadata?.contentType).toBe("text/plain");

    const getResponse = await worker.fetch(
      new Request(`${origin}/api/files/${upload.fileId}`),
      env,
      createExecutionContext(),
    );
    expect(getResponse.status).toBe(200);
    await expect(getResponse.text()).resolves.toBe("r2-payload");
  });
});

describe("cloudflare worker OAuth clients from the environment", () => {
  const oauthApp = {
    service: "envapp",
    displayName: "Env App",
    categories: ["Developer Tools"],
    authTypes: ["oauth2"],
    auth: [
      {
        type: "oauth2",
        authorizationUrl: "https://envapp.example.com/oauth/authorize",
        tokenUrl: "https://envapp.example.com/oauth/token",
        scopes: ["read"],
        tokenEndpointAuthMethod: "client_secret_post",
      },
    ],
    actions: [],
  };
  // The default worker has already cached a catalog without this provider, so these tests use their own.
  const oauthWorker = createCloudflareWorker();
  const databases: SqliteD1Database[] = [];
  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
  });

  function createOAuthEnv(variables: Record<string, string>): CloudflareEnv {
    const database = new SqliteD1Database();
    databases.push(database);
    return {
      ...createEnv(),
      DB: database,
      ASSETS: memoryAssets({
        "/catalog/index.json": { version: 1, providerCount: 2, chunks: ["apps-0000.json"] },
        "/catalog/apps-0000.json": [provider, oauthApp],
      }),
      ...variables,
    };
  }

  function send(env: CloudflareEnv, origin: string, path: string, init?: RequestInit): Promise<Response> {
    return oauthWorker.fetch(new Request(`${origin}${path}`, init), env, createExecutionContext());
  }

  it("authorizes with the environment client, lists it without its secret, and refuses admin writes", async () => {
    const origin = "https://oauth-env.example.com";
    const env = createOAuthEnv({
      OAUTH_ENVAPP_CLIENT_ID: "env-client-id",
      OAUTH_ENVAPP_CLIENT_SECRET: "env-client-secret",
    });

    const list = await send(env, origin, "/api/oauth/configs");
    expect(list.status).toBe(200);
    const body = await list.text();
    expect(JSON.parse(body)).toMatchObject([
      { service: "envapp", configured: true, clientId: "env-client-id", configSource: "environment" },
    ]);
    expect(body).not.toContain("env-client-secret");

    const started = await send(env, origin, "/api/oauth/connection-requests", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "envapp", connectionName: "work" }),
    });
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    expect(new URL(authorizationUrl).searchParams.get("client_id")).toBe("env-client-id");

    for (const init of [
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "stored-client-id", clientSecret: "stored-client-secret" }),
      },
      { method: "DELETE" },
    ]) {
      const response = await send(env, origin, "/api/oauth/configs/envapp", init);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "oauth_client_config_from_environment" } });
    }
  });

  it("keeps the admin API path when no environment client is set", async () => {
    const origin = "https://oauth-env-unset.example.com";
    const env = createOAuthEnv({});

    const saved = await send(env, origin, "/api/oauth/configs/envapp", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "stored-client-id", clientSecret: "stored-client-secret" }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ configured: true, configSource: "stored" });
    const list = await send(env, origin, "/api/oauth/configs");
    const body = await list.text();
    expect(JSON.parse(body)).toMatchObject([{ service: "envapp", clientId: "stored-client-id" }]);
    expect(body).not.toContain("stored-client-secret");
  });

  it("fails startup for a half pair, naming the missing variable", async () => {
    const env = createOAuthEnv({ OAUTH_ENVAPP_CLIENT_ID: "env-client-id" });
    await expect(send(env, "https://oauth-env-half.example.com", "/health")).rejects.toThrow(
      "OAUTH_ENVAPP_CLIENT_SECRET is required when OAUTH_ENVAPP_CLIENT_ID is set.",
    );
  });

  it("fails startup for a variable that names a non-OAuth or unknown service", async () => {
    for (const [name, message] of [
      ["OAUTH_EXAMPLE", "example does not support oauth2"],
      ["OAUTH_NOPE", "OAUTH_NOPE_CLIENT_ID"],
    ]) {
      const env = createOAuthEnv({ [`${name}_CLIENT_ID`]: "id", [`${name}_CLIENT_SECRET`]: "secret" });
      await expect(send(env, "https://oauth-env-unknown.example.com", "/health")).rejects.toThrow(message);
    }
  });
});

describe("cloudflare worker custom providers", () => {
  const greet = defineProviderAction("customgreet", {
    name: "greet",
    description: "Greet someone.",
    operationType: "read",
    inputSchema: schema.requiredObject("Greeting input.", { name: schema.nonEmptyString("Who to greet.") }),
    outputSchema: schema.object("Greeting output.", { greeting: schema.string("The greeting.") }),
  });
  const customGreet: CustomProvider = {
    definition: {
      service: "customgreet",
      displayName: "Custom Greeter",
      categories: ["Productivity"],
      authTypes: ["no_auth"],
      auth: [{ type: "no_auth" }],
      actions: [greet],
    },
    load: async () => ({
      executors: {
        "customgreet.greet": async (input) => ({
          ok: true,
          output: { greeting: `Hello, ${(input as { name: string }).name}!` },
        }),
      },
    }),
  };

  it("lists and executes a custom provider next to the bundled ones", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const binding = new SqliteD1Database();
    const hosted = createCloudflareWorker({ customProviders: [customGreet] });
    const env = { ...createEnv(), DB: binding, OOMOL_CONNECT_RUNTIME_TOKEN: "host-token" };
    const request = (path: string, body?: unknown) =>
      hosted.fetch(
        new Request(`https://host-providers.example.com${path}`, {
          method: body ? "POST" : "GET",
          headers: { "authorization": "Bearer host-token", "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
        createExecutionContext(),
      );
    try {
      const listed = await (await request("/v1/actions?service=customgreet")).json();
      expect(JSON.stringify(listed)).toContain("customgreet.greet");
      const response = await request("/v1/actions/customgreet.greet", { input: { name: "Ada" } });
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({ greeting: "Hello, Ada!" });
      // The plain worker knows nothing of the custom provider.
      const plain = await worker.fetch(
        new Request("https://host-providers.example.com/v1/actions/customgreet.greet", {
          method: "POST",
          headers: { "authorization": "Bearer host-token", "content-type": "application/json" },
          body: JSON.stringify({ input: { name: "x" } }),
        }),
        env,
        createExecutionContext(),
      );
      expect(plain.status).toBeGreaterThanOrEqual(400);
    } finally {
      binding.close();
    }
  });

  it("keeps the provider list passed at creation when the host changes its array later", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const binding = new SqliteD1Database();
    const providers = [customGreet];
    const hosted = createCloudflareWorker({ customProviders: providers });
    providers.length = 0;
    const env = { ...createEnv(), DB: binding, OOMOL_CONNECT_RUNTIME_TOKEN: "host-token" };
    const request = (path: string, body?: unknown) =>
      hosted.fetch(
        new Request(`https://host-snapshot.example.com${path}`, {
          method: body ? "POST" : "GET",
          headers: { "authorization": "Bearer host-token", "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
        createExecutionContext(),
      );
    try {
      expect(JSON.stringify(await (await request("/v1/actions?service=customgreet")).json())).toContain(
        "customgreet.greet",
      );
      expect((await request("/v1/actions/customgreet.greet", { input: { name: "Ada" } })).status).toBe(200);
    } finally {
      binding.close();
    }
  });

  it("rejects a custom provider that shadows a bundled service or repeats another", () => {
    const shadow: CustomProvider = {
      ...customGreet,
      definition: { ...customGreet.definition, service: "github", actions: [] },
    };
    expect(() => createCloudflareWorker({ customProviders: [shadow] })).toThrow(
      "Provider service already registered: github",
    );
    expect(() => createCloudflareWorker({ customProviders: [customGreet, customGreet] })).toThrow(
      "Provider service already registered: customgreet",
    );
  });

  it("reserves SFTP even when the Worker was built with a narrower allowlist", async () => {
    const shadow: CustomProvider = {
      ...customGreet,
      definition: { ...customGreet.definition, service: "sftp", actions: [] },
    };
    vi.resetModules();
    vi.doMock("../providers/registry.cloudflare.generated.ts", () => ({
      executorModules: { github: vi.fn() },
      excludedServices: ["sftp"],
    }));
    try {
      const { createCloudflareWorker: createSubset } = await import("./cloudflare.ts");
      expect(() => createSubset({ customProviders: [shadow] })).toThrow("Provider service already registered: sftp");
    } finally {
      vi.doUnmock("../providers/registry.cloudflare.generated.ts");
      vi.resetModules();
    }
  });

  it("rejects an invalid service id or a stray action when the worker is created", () => {
    const invalid: CustomProvider = { ...customGreet, definition: { ...customGreet.definition, service: "Not Valid" } };
    expect(() => createCloudflareWorker({ customProviders: [invalid] })).toThrow("Not Valid");
    const stray: CustomProvider = {
      ...customGreet,
      definition: { ...customGreet.definition, actions: [{ ...greet, id: "other.greet", service: "other" }] },
    };
    expect(() => createCloudflareWorker({ customProviders: [stray] })).toThrow("other.greet");
  });

  it("loads a custom provider module once across executions", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    let release!: () => void;
    const pending = new Promise<void>((resolve) => (release = resolve));
    const load = vi.fn(async () => {
      await pending;
      return customGreet.load();
    });
    const binding = new SqliteD1Database();
    const hosted = createCloudflareWorker({ customProviders: [{ ...customGreet, load }] });
    const env = { ...createEnv(), DB: binding, OOMOL_CONNECT_RUNTIME_TOKEN: "host-token" };
    const execute = () =>
      hosted.fetch(
        new Request("https://host-providers.example.com/v1/actions/customgreet.greet", {
          method: "POST",
          headers: { "authorization": "Bearer host-token", "content-type": "application/json" },
          body: JSON.stringify({ input: { name: "Ada" } }),
        }),
        env,
        createExecutionContext(),
      );
    try {
      // Both first uses start while the load is still pending and share it.
      const first = execute();
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      const second = execute();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(load).toHaveBeenCalledTimes(1);
      release();
      expect((await Promise.all([first, second])).map((response) => response.status)).toEqual([200, 200]);
      expect((await execute()).status).toBe(200);
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      binding.close();
    }
  });
});

function createEnv(): CloudflareEnv {
  return {
    DB: new EmptyMarketplaceD1Database(),
    TRANSIT_FILES: new UnusedR2Bucket(),
    ASSETS: memoryAssets(chunkedCatalog()),
  };
}

function createExecutionContext(): Parameters<typeof worker.fetch>[2] {
  return {
    waitUntil() {},
    passThroughOnException() {},
  };
}

/** The asset layout `scripts/copy-catalog-assets.ts` emits, so the worker tests boot the shipped path. */
function chunkedCatalog(): Record<string, unknown> {
  return {
    "/catalog/index.json": { version: 1, providerCount: 1, chunks: ["apps-0000.json"] },
    "/catalog/apps-0000.json": [provider],
  };
}

function memoryAssets(files: Record<string, unknown>): AssetsBinding {
  return {
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (!(pathname in files)) {
        return new Response("not found", { status: 404 });
      }

      return Response.json(files[pathname]);
    },
  };
}

class EmptyMarketplaceD1Database implements D1DatabaseBinding {
  async batch(statements: D1PreparedStatementBinding[]): Promise<{ results: Record<string, unknown>[] }[]> {
    return Promise.all(statements.map((statement) => statement.all<Record<string, unknown>>()));
  }
  prepare(query: string): D1PreparedStatementBinding {
    if (
      [
        "select value from marketplace_config where id = 1",
        "select 1 from runtime_tokens limit 1",
        "select service, revision from custom_mcp order by service",
        "select * from custom_mcp order by service",
      ].includes(query)
    ) {
      return new EmptyMarketplaceConfigStatement();
    }
    throw new Error(`Unexpected D1 query: ${query}`);
  }
}

class EmptyMarketplaceConfigStatement implements D1PreparedStatementBinding {
  bind(): D1PreparedStatementBinding {
    return this;
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return null;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    return { results: [] };
  }

  async run(): Promise<{ success: boolean; meta: { changes?: number } }> {
    throw new Error("Unexpected D1 run");
  }
}

class UnusedR2Bucket implements R2BucketBinding {
  async put(): Promise<unknown> {
    throw new Error("Unexpected R2 put");
  }

  async get(): Promise<R2ObjectBinding | null> {
    throw new Error("Unexpected R2 get");
  }

  async delete(): Promise<void> {
    throw new Error("Unexpected R2 delete");
  }

  async list(): Promise<{ objects: { key: string }[]; truncated: boolean }> {
    throw new Error("Unexpected R2 list");
  }
}

class MemoryKVNamespace implements KVNamespaceBinding {
  private readonly store = new Map<string, { bytes: ArrayBuffer; expirationTtl?: number }>();

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: { expirationTtl?: number; expiration?: number },
  ): Promise<void> {
    this.store.set(key, { bytes: await toArrayBuffer(value), expirationTtl: options?.expirationTtl });
  }

  get(key: string, type: "text"): Promise<string | null>;
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  async get(key: string, type: "text" | "arrayBuffer"): Promise<string | ArrayBuffer | null> {
    const stored = this.store.get(key);
    if (!stored) {
      return null;
    }
    return type === "text" ? new TextDecoder().decode(stored.bytes) : stored.bytes.slice(0);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async list(options?: { prefix?: string }) {
    const prefix = options?.prefix ?? "";
    return {
      keys: [...this.store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    };
  }

  entry(key: string): { bytes: ArrayBuffer; expirationTtl?: number } | undefined {
    return this.store.get(key);
  }
}

class MemoryR2Bucket implements R2BucketBinding {
  private readonly objects = new Map<string, MemoryR2Object>();

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown> {
    this.objects.set(key, new MemoryR2Object(await toArrayBuffer(value), options?.httpMetadata));
    return {};
  }

  async get(key: string): Promise<R2ObjectBinding | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(options?: { prefix?: string }) {
    const prefix = options?.prefix ?? "";
    return {
      objects: [...this.objects.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })),
      truncated: false,
    };
  }

  stored(key: string): MemoryR2Object | undefined {
    return this.objects.get(key);
  }
}

class MemoryR2Object implements R2ObjectBinding {
  readonly body: ReadableStream;
  readonly httpMetadata?: { contentType?: string };

  private readonly bytes: ArrayBuffer;

  constructor(bytes: ArrayBuffer, httpMetadata?: { contentType?: string }) {
    this.bytes = bytes;
    this.body = new Blob([bytes]).stream();
    this.httpMetadata = httpMetadata;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytes.slice(0);
  }
}

async function toArrayBuffer(
  value: string | ArrayBuffer | ArrayBufferView | ReadableStream | Blob,
): Promise<ArrayBuffer> {
  if (typeof value === "string") {
    return new TextEncoder().encode(value).buffer;
  }
  if (value instanceof Blob) {
    return await value.arrayBuffer();
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return new Uint8Array(bytes).buffer;
  }

  return await new Response(value).arrayBuffer();
}

it("processes scheduled cleanup without an HTTP request, public origin or asset bindings", async () => {
  const binding = new SqliteD1Database();
  const secretCodec = await createWorkerSecretCodec("scheduled-key");
  const database = new D1RuntimeDatabase(binding, { secretCodec });
  const project = { id: "managed", projectId: "project", baseUrl: "https://saas.example", apiKey: "project-key" };
  await database.saasProjectStore.saveProject(project);
  const now = new Date().toISOString();
  const lease = await database.connectionRequestStore.createSaas({
    connectionRequestId: crypto.randomUUID(),
    connectionId: crypto.randomUUID(),
    connectionName: "scheduled",
    owner: "admin",
    service: "example",
    managedProjectId: "managed",
    providerConfigId: "config",
    externalUserId: "user",
    createdAt: now,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
  });
  await database.connectionRequestStore.saveSaasRequest(lease, "remote");
  await database.connectionRequestStore.saveSaasCandidate(lease, {
    connectedAccountId: "account",
    status: "active",
    comment: null,
    profile: { accountId: "user", displayName: "User", grantedScopes: [] },
  });
  await database.connectionRequestStore.cancelSaas(lease.pending.connectionRequestId, "admin");
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ success: true, data: { connectedAccountId: "account", deleted: true } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const pending: Promise<unknown>[] = [];
  try {
    await worker.scheduled(
      {},
      { DB: binding, TRANSIT_FILES: new UnusedR2Bucket(), OOMOL_CONNECT_ENCRYPTION_KEY: "scheduled-key" },
      {
        waitUntil(promise) {
          pending.push(promise);
        },
        passThroughOnException() {},
      },
    );
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][1]?.method).toBe("DELETE");
    expect(await database.saasProjectStore.getCleanupStats()).toMatchObject({ pending: 0, manual: 0 });
  } finally {
    binding.close();
    vi.unstubAllGlobals();
  }
});
