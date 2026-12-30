import type { CatalogStore } from "../catalog-store.ts";
import type { IConnectionStore, StoredConnection } from "../connection-store.ts";
import type { ActionPolicyService } from "../core/action-policy.ts";
import type { TokenPolicy } from "../core/action-policy.ts";
import type { ActionSearchIndexProvider } from "../core/action-search.ts";
import type {
  ActionDefinition,
  ActionExecutor,
  ProviderDefinition,
  ProviderProxyExecutor,
  ResolvedCredential,
  TransitFileUpload,
} from "../core/types.ts";
import type { IOAuthClientConfigStore, OAuthClientConfig } from "../oauth/oauth-client-config-service.ts";
import type { IOAuthStateStore, OAuthAuthorizationState } from "../oauth/oauth-flow-service.ts";
import type { IProviderLoader } from "../providers/provider-loader.ts";
import type { RuntimeActionHttpResult } from "./api/runtime-api.ts";
import type { RuntimeJwtVerifier } from "./api/runtime-jwt.ts";
import type { Logger } from "./logger.ts";
import type { McpOutputMode } from "./mcp-settings.ts";
import type { ISecretCodec } from "./secrets/secret-codec-core.ts";
import type {
  CompleteIdempotencyInput,
  IdempotencyClaimInput,
  IdempotencyClaimResult,
  IIdempotencyStore,
} from "./storage/idempotency-store.ts";
import type { IRuntimePolicyStore, RuntimePolicyRecord } from "./storage/runtime-policy-store.ts";
import type { IRunLogStore, RunLog, RunLogListInput, RunLogPage } from "./storage/runtime-store.ts";
import type { IRuntimeTokenStore, RuntimeTokenRecord } from "./storage/runtime-token-service.ts";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog-store.ts";
import { ConnectionService } from "../connection-service.ts";
import { ActionPolicyService as LocalActionPolicyService } from "../core/action-policy.ts";
import { buildActionSearchIndex } from "../core/action-search.ts";
import { CustomMcpCatalog } from "../custom-mcp/catalog.ts";
import { CustomMcpLoader } from "../custom-mcp/loader.ts";
import { CustomMcpService } from "../custom-mcp/service.ts";
import { MarketplaceError, MarketplaceService } from "../marketplace/marketplace-service.ts";
import { OAuthClientConfigService } from "../oauth/oauth-client-config-service.ts";
import { OAuthFlowService } from "../oauth/oauth-flow-service.ts";
import { defineProviderProxy } from "../providers/provider-proxy.ts";
import { actionInputMaxDepth, hashActionRequest, hashIdempotencyKey } from "./actions/action-idempotency.ts";
import { ActionRunner } from "./actions/action-runner.ts";
import { registerStaticRoutes } from "./api/static-routes.ts";
import { ConnectServer } from "./connect-server.ts";
import { TransitFileService } from "./files/transit-files.ts";
import { AesGcmSecretCodec, PlainTextSecretCodec } from "./secrets/secret-codec.ts";
import { decodeRunLogCursor, encodeRunLogCursor } from "./storage/runtime-store.ts";
import { RuntimeTokenService } from "./storage/runtime-token-service.ts";
import { SqliteRuntimeDatabase } from "./storage/sqlite/runtime-store.ts";

const apiKeyProvider: ProviderDefinition = {
  service: "example",
  displayName: "Example",
  categories: ["Developer Tools"],
  authTypes: ["api_key"],
  auth: [{ type: "api_key" }],
  actions: [],
};

const requestDatabases: SqliteRuntimeDatabase[] = [];
afterEach(() => {
  for (const database of requestDatabases.splice(0)) database.close();
});

const oauthProvider: ProviderDefinition = {
  service: "oauth_example",
  displayName: "OAuth Example",
  categories: ["Developer Tools"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://example.com/oauth/authorize",
      tokenUrl: "https://example.com/oauth/token",
      scopes: ["read", "write"],
      tokenEndpointAuthMethod: "client_secret_post",
      clientConfigFields: [
        {
          key: "appBearerToken",
          label: "App Bearer Token",
          inputType: "password",
          required: false,
          secret: true,
          location: "secretExtra",
        },
      ],
    },
  ],
  actions: [],
};

const echoAction: ActionDefinition = {
  id: "example.echo",
  service: "example",
  name: "echo",
  description: "Echo input.",
  operationType: "write",
  requiredScopes: [],
  providerPermissions: [],
  inputSchema: { type: "object" },
  outputSchema: { type: "object" },
};

const followUpAction: ActionDefinition = {
  ...echoAction,
  id: "example.follow_up",
  name: "follow_up",
};

const catalogOnlyProvider: ProviderDefinition = {
  ...apiKeyProvider,
  service: "catalog_only",
  displayName: "Catalog Only",
  actions: [
    {
      ...echoAction,
      id: "catalog_only.query",
      service: "catalog_only",
      name: "query",
    },
  ],
};

const catalogOnlyOAuthProvider: ProviderDefinition = {
  ...oauthProvider,
  service: "oauth_catalog_only",
  displayName: "OAuth Catalog Only",
  actions: [
    {
      ...echoAction,
      id: "oauth_catalog_only.query",
      service: "oauth_catalog_only",
      name: "query",
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ConnectServer", () => {
  it.each([
    ["success", 200],
    ["provider_failure", 500],
    ["cancelled", 400],
    ["audit_failure", 200],
    ["auth_failure", 401],
    ["policy_failure", 500],
  ])("logs request and phase timings for %s", async (outcome, status) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { entries, logger } = createTestLogger();
    const controller = new AbortController();
    const catalog = createCatalogStore([{ ...apiKeyProvider, actions: [echoAction] }], {
      executableActionIds: [echoAction.id],
    });
    const getAction = catalog.getAction;
    vi.spyOn(catalog, "getAction").mockImplementation(async (id) => {
      now += 5;
      return getAction(id);
    });
    const runtimePolicyStore = new MemoryRuntimePolicyStore();
    vi.spyOn(runtimePolicyStore, "get").mockImplementation(async () => {
      now += 3;
      if (outcome === "policy_failure") throw new Error("private-policy-data");
      return undefined;
    });
    vi.spyOn(ConnectionService.prototype, "getConnectionSummary").mockImplementation(async () => {
      now += 11;
      return undefined;
    });
    vi.spyOn(ConnectionService.prototype, "resolveConnection").mockImplementation(async () => {
      now += 13;
      return { source: "local" };
    });
    const runs = new MemoryRunLogStore(outcome === "audit_failure" ? new Error("private-audit-data") : undefined);
    const add = runs.add.bind(runs);
    vi.spyOn(runs, "add").mockImplementation(async (run) => {
      now += 19;
      return add(run);
    });
    const app = createTestServer([apiKeyProvider], {
      catalog,
      runs,
      logger,
      runtimePolicyStore,
      auth: {
        verifyRuntimeJwt: async () => {
          now += 2;
          return outcome !== "auth_failure";
        },
      },
      providerLoader: {
        loadActionExecutor: async () => {
          now += 7;
          return async () => {
            now += 17;
            if (outcome === "cancelled") controller.abort();
            controller.signal.throwIfAborted();
            if (outcome === "provider_failure") throw new Error("private-provider-data");
            return { ok: true, output: {} };
          };
        },
        loadProxyExecutor: async () => undefined,
        loadCredentialValidators: async () => undefined,
      },
    }).createApp();
    const response = await app.fetch(
      new Request("http://localhost/v1/actions/example.echo?token=private-query", {
        method: "POST",
        headers: { "authorization": "Bearer private-credential", "content-type": "application/json" },
        body: JSON.stringify({ input: {} }),
        signal: controller.signal,
      }),
    );

    expect(response.status).toBe(status);
    const requestLogs = entries.filter((entry) => entry.message === "runtime request completed");
    expect(requestLogs).toHaveLength(1);
    const phases =
      outcome === "auth_failure"
        ? { authMs: 2 }
        : outcome === "policy_failure"
          ? { authMs: 2, policyMs: 3 }
          : { authMs: 2, policyMs: 3, schemaMs: 5, credentialMs: 24, executorLoadMs: 7, providerMs: 17, auditMs: 19 };
    const totalMs = outcome === "auth_failure" ? 2 : outcome === "policy_failure" ? 5 : 77;
    expect(requestLogs[0].fields).toEqual({
      method: "POST",
      path: "/v1/actions/example.echo",
      status,
      cancelled: outcome === "cancelled",
      timings: { requestId: expect.any(String), totalMs, phases },
    });
    const actionLog = entries.find((entry) =>
      ["action run completed", "action run failed", "action run cancelled"].includes(entry.message),
    );
    if (actionLog) {
      expect(actionLog.fields.timings).toEqual(requestLogs[0].fields.timings);
      expect(actionLog.fields).toMatchObject({ auditPersisted: outcome !== "audit_failure" });
    }
    expect(JSON.stringify(requestLogs)).not.toContain("private-");
  });

  describe("Feishu inbound event verification", () => {
    const feishuProvider: ProviderDefinition = {
      service: "feishu_app_bot",
      displayName: "Feishu App Bot",
      categories: ["Communication"],
      authTypes: ["custom_credential"],
      auth: [
        {
          type: "custom_credential",
          fields: [
            { key: "appId", label: "App ID", inputType: "text", required: true, secret: false },
            {
              key: "verificationToken",
              label: "Verification Token",
              inputType: "password",
              required: false,
              secret: true,
            },
            { key: "encryptKey", label: "Encrypt Key", inputType: "password", required: false, secret: true },
          ],
        },
      ],
      actions: [],
    };

    function verify(app: ReturnType<ConnectServer["createApp"]>, body: object) {
      return app.request("/v1/providers/feishu_app_bot/events/verify", {
        method: "POST",
        headers: { "authorization": "Bearer verify-token", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    it("verifies a challenge with the selected Feishu connection", async () => {
      const app = createTestServer([feishuProvider], { eventVerifyToken: "verify-token" }).createApp();
      const connection = await app.request("/api/connections/feishu_app_bot", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authType: "custom_credential",
          connectionName: "default",
          values: {
            appId: "cli_fixture",
            verificationToken: "feishu-token",
            encryptKey: "feishu-encrypt-key",
          },
        }),
      });
      expect(connection.status).toBe(200);

      const response = await verify(app, { type: "url_verification", token: "feishu-token", challenge: "ok" });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        success: true,
        data: { valid: true, appId: "cli_fixture", challenge: "ok", signatureVerified: false },
      });
    });

    it("verifies a signed encrypted event through the route", async () => {
      const app = createTestServer([feishuProvider], { eventVerifyToken: "verify-token" }).createApp();
      const values = {
        appId: "cli_fixture",
        verificationToken: "feishu-token",
        encryptKey: "feishu-encrypt-key",
      };
      const connection = await app.request("/api/connections/feishu_app_bot", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authType: "custom_credential", connectionName: "default", values }),
      });
      expect(connection.status).toBe(200);
      const header = {
        app_id: values.appId,
        tenant_key: "tenant-1",
        event_id: "evt-1",
        event_type: "im.message.receive_v1",
      };
      const event = { message: { message_id: "om-1", content: JSON.stringify({ text: "你好" }) } };
      const iv = randomBytes(16);
      const cipher = createCipheriv("aes-256-cbc", createHash("sha256").update(values.encryptKey).digest(), iv);
      const encrypted = Buffer.concat([
        iv,
        cipher.update(JSON.stringify({ schema: "2.0", header: { ...header, token: values.verificationToken }, event })),
        cipher.final(),
      ]);
      const body = JSON.stringify({ encrypt: encrypted.toString("base64") }, null, 2);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const nonce = "fixture-nonce";
      const signature = createHash("sha256")
        .update(timestamp + nonce + values.encryptKey)
        .update(body)
        .digest("hex");

      const response = await app.request("/v1/providers/feishu_app_bot/events/verify", {
        method: "POST",
        headers: {
          "authorization": "Bearer verify-token",
          "content-type": "application/json",
          "x-lark-request-timestamp": timestamp,
          "x-lark-request-nonce": nonce,
          "x-lark-signature": signature,
        },
        body,
      });

      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toMatchObject({
        success: true,
        data: {
          valid: true,
          appId: values.appId,
          tenantKey: "tenant-1",
          signatureVerified: true,
          payload: { schema: "2.0", header, event },
        },
      });
      expect(result.data.payload.header).not.toHaveProperty("token");
      expect(JSON.stringify(result)).not.toContain(values.verificationToken);
      expect(JSON.stringify(result)).not.toContain(values.encryptKey);
    });

    it("is disabled without a dedicated verification token", async () => {
      const app = createTestServer([feishuProvider]).createApp();

      const response = await verify(app, {});

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toMatchObject({
        success: false,
        errorCode: "event_verification_disabled",
      });
    });

    it.each(["verificationToken", "encryptKey"])("rejects a connection without %s", async (missingField) => {
      const app = createTestServer([feishuProvider], { eventVerifyToken: "verify-token" }).createApp();
      const connection = await app.request("/api/connections/feishu_app_bot", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authType: "custom_credential",
          connectionName: "default",
          values: {
            appId: "cli_fixture",
            verificationToken: missingField === "verificationToken" ? undefined : "feishu-token",
            encryptKey: missingField === "encryptKey" ? undefined : "feishu-encrypt-key",
          },
        }),
      });
      expect(connection.status).toBe(200);

      const response = await verify(app, { type: "url_verification", token: "feishu-token", challenge: "ok" });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        success: false,
        errorCode: "event_verification_not_configured",
      });
    });

    it("requires the dedicated verification token", async () => {
      const app = createTestServer([feishuProvider], { eventVerifyToken: "verify-token" }).createApp();
      const response = await app.request("/v1/providers/feishu_app_bot/events/verify", {
        method: "POST",
        headers: { "authorization": "Bearer wrong", "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(401);
    });

    it("fails closed when the selected Feishu connection is missing", async () => {
      const app = createTestServer([feishuProvider], { eventVerifyToken: "verify-token" }).createApp();

      const response = await verify(app, { type: "url_verification", token: "feishu-token", challenge: "ok" });

      expect(response.status).toBe(409);
    });
  });

  describe("Microsoft Teams bot event verification", () => {
    const teamsBotProvider: ProviderDefinition = {
      service: "microsoft_teams_bot",
      displayName: "Microsoft Teams Bot",
      categories: ["Communication"],
      authTypes: ["custom_credential"],
      auth: [
        {
          type: "custom_credential",
          fields: [{ key: "appId", label: "App ID", inputType: "text", required: true, secret: false }],
        },
      ],
      actions: [],
    };

    function verify(app: ReturnType<ConnectServer["createApp"]>, headers: Record<string, string> = {}) {
      return app.request("/v1/providers/microsoft_teams_bot/events/verify", {
        method: "POST",
        headers: { authorization: "Bearer verify-token", ...headers },
        body: "{}",
      });
    }

    it("is disabled without a verification token", async () => {
      const app = createTestServer([teamsBotProvider]).createApp();
      expect((await verify(app)).status).toBe(404);
    });

    it("requires the dedicated verification token", async () => {
      const app = createTestServer([teamsBotProvider], { eventVerifyToken: "verify-token" }).createApp();
      expect((await verify(app, { authorization: "Bearer wrong" })).status).toBe(401);
    });

    it("requires a connected bot, selected the way Actions select a connection", async () => {
      const app = createTestServer([teamsBotProvider], { eventVerifyToken: "verify-token" }).createApp();
      expect((await verify(app)).status).toBe(409);
      expect((await verify(app, { "x-oo-connector-alias": "missing" })).status).toBe(404);
    });
  });

  describe("Slack inbound event verification", () => {
    const slackProvider: ProviderDefinition = {
      ...oauthProvider,
      service: "slackbot",
      displayName: "Slack Bot",
      auth: [
        {
          ...(oauthProvider.auth[0] as Extract<ProviderDefinition["auth"][number], { type: "oauth2" }>),
          clientConfigFields: [
            {
              key: "appId",
              label: "App ID",
              inputType: "text",
              required: false,
              secret: false,
            },
            {
              key: "signingSecret",
              label: "Signing Secret",
              inputType: "password",
              required: false,
              secret: true,
              location: "secretExtra",
            },
          ],
        },
      ],
    };
    const signingSecret = "route-signing-secret";

    async function sign(body: string, timestamp: string): Promise<string> {
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(signingSecret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`v0:${timestamp}:${body}`)));
      return `v0=${[...mac].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
    }

    async function configure(app: ReturnType<ConnectServer["createApp"]>): Promise<void> {
      const response = await app.request("/api/oauth/configs/slackbot", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "client",
          clientSecret: "secret",
          extra: { appId: "A123" },
          secretExtra: { signingSecret },
        }),
      });
      expect(response.status).toBe(200);
    }

    async function verifyRequest(
      app: ReturnType<ConnectServer["createApp"]>,
      body: string,
      headers: Record<string, string> = {},
    ): Promise<Response> {
      const timestamp = String(Math.floor(Date.now() / 1000));
      return app.request("/v1/providers/slackbot/events/verify", {
        method: "POST",
        headers: {
          "authorization": "Bearer verify-token",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": await sign(body, timestamp),
          ...headers,
        },
        body,
      });
    }

    it("is disabled when no verification token is configured", async () => {
      const app = createTestServer([slackProvider]).createApp();
      const response = await app.request("/v1/providers/slackbot/events/verify", { method: "POST", body: "{}" });
      expect(response.status).toBe(404);
    });

    it("rejects a missing or wrong bearer token", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
      }).createApp();
      await configure(app);
      expect((await verifyRequest(app, "{}", { authorization: "Bearer wrong" })).status).toBe(401);
      expect((await verifyRequest(app, "{}", { authorization: "" })).status).toBe(401);
    });

    it("reports not configured until appId and signing secret are saved", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
      }).createApp();
      expect((await verifyRequest(app, "{}")).status).toBe(409);
    });

    it("accepts a signed event for the configured app and does not require the admin token", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
        auth: { adminToken: "admin-token", runtimeToken: "runtime-token" },
      }).createApp();
      const configured = await app.request("/api/oauth/configs/slackbot", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "authorization": "Bearer admin-token",
        },
        body: JSON.stringify({
          clientId: "client",
          clientSecret: "secret",
          extra: { appId: "A123" },
          secretExtra: { signingSecret },
        }),
      });
      expect(configured.status).toBe(200);
      const body = JSON.stringify({
        type: "event_callback",
        api_app_id: "A123",
      });
      const response = await verifyRequest(app, body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        message: "OK",
        meta: {},
        data: { valid: true, appId: "A123", challenge: null },
      });
      for (const token of ["admin-token", "runtime-token"]) {
        const rejected = await verifyRequest(app, body, { authorization: `Bearer ${token}` });
        expect(rejected.status).toBe(401);
        expect(await rejected.json()).toMatchObject({ success: false, errorCode: "unauthorized" });
      }
    });

    it("accepts a signed form-urlencoded interaction callback", async () => {
      const app = createTestServer([slackProvider], { eventVerifyToken: "verify-token" }).createApp();
      await configure(app);
      const body = "payload=%7B%22type%22%3A%22block_actions%22%7D";
      const response = await verifyRequest(app, body, {
        "content-type": "application/x-www-form-urlencoded; charset=utf-8",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        success: true,
        data: { valid: true, appId: "A123", challenge: null },
      });
    });

    it("returns a client error for a signed but malformed payload", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
      }).createApp();
      await configure(app);
      const response = await verifyRequest(app, "{");
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, errorCode: "invalid_event_payload", data: null });
    });

    it("rejects a forged signature and a foreign app id", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
      }).createApp();
      await configure(app);
      const body = JSON.stringify({
        type: "event_callback",
        api_app_id: "A123",
      });
      expect(
        (
          await verifyRequest(app, body, {
            "x-slack-signature": `v0=${"0".repeat(64)}`,
          })
        ).status,
      ).toBe(401);
      const foreign = await verifyRequest(app, JSON.stringify({ type: "event_callback", api_app_id: "AOTHER" }));
      expect(foreign.status).toBe(403);
      expect(await foreign.json()).toMatchObject({ success: false, errorCode: "webhook_app_mismatch", data: null });
    });

    it("preserves omitted secrets and explicitly clears the signing secret", async () => {
      const app = createTestServer([slackProvider], { eventVerifyToken: "verify-token" }).createApp();
      await configure(app);
      const save = (secretExtra: Record<string, string>) =>
        app.request("/api/oauth/configs/slackbot", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ clientId: "client", extra: { appId: "A123" }, secretExtra }),
        });
      const saved = await save({});
      expect(saved.status).toBe(200);
      expect(JSON.stringify(await saved.json())).not.toContain(signingSecret);
      const event = JSON.stringify({ type: "event_callback", api_app_id: "A123" });
      expect((await verifyRequest(app, event)).status).toBe(200);
      expect((await save({ signingSecret: "" })).status).toBe(200);
      const cleared = await verifyRequest(app, event);
      expect(cleared.status).toBe(409);
      expect(await cleared.json()).toMatchObject({ errorCode: "event_verification_not_configured" });
    });

    it("accepts a challenge and rejects malformed or foreign challenge envelopes", async () => {
      const app = createTestServer([slackProvider], { eventVerifyToken: "verify-token" }).createApp();
      await configure(app);
      const success = await verifyRequest(app, JSON.stringify({ type: "url_verification", challenge: "hello" }));
      expect(success.status).toBe(200);
      expect(await success.json()).toMatchObject({ data: { valid: true, appId: "A123", challenge: "hello" } });
      const foreign = await verifyRequest(
        app,
        JSON.stringify({ type: "url_verification", challenge: "hello", api_app_id: "OTHER" }),
      );
      expect(foreign.status).toBe(403);
      expect(await foreign.json()).toMatchObject({ errorCode: "webhook_app_mismatch" });
      for (const payload of [{ api_app_id: "A123" }, { type: "url_verification" }]) {
        const invalid = await verifyRequest(app, JSON.stringify(payload));
        expect(invalid.status).toBe(400);
        expect(await invalid.json()).toMatchObject({ errorCode: "invalid_event_payload" });
      }
    });

    it("rejects requests that declare an oversized body", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
      }).createApp();
      await configure(app);
      const response = await verifyRequest(app, "{}", {
        "content-length": String(64 * 1024 + 1),
      });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({
        success: false,
        errorCode: "webhook_request_too_large",
        data: null,
      });
    });

    it("rejects an oversized streamed body without content-length", async () => {
      const app = createTestServer([slackProvider], {
        eventVerifyToken: "verify-token",
      }).createApp();
      await configure(app);
      const request = new Request("http://localhost:3000/v1/providers/slackbot/events/verify", {
        method: "POST",
        headers: { authorization: "Bearer verify-token" },
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(64 * 1024 + 1));
            controller.close();
          },
        }),
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      expect(request.headers.has("content-length")).toBe(false);
      const response = await app.request(request);
      expect(response.status).toBe(413);
    });
  });

  it.each([401, 403, 502, 504])("preserves Marketplace error status %s", async (status) => {
    const database = new SqliteRuntimeDatabase(":memory:");
    requestDatabases.push(database);
    const marketplace = new MarketplaceService({
      catalog: createCatalogStore([apiKeyProvider]),
      store: database.marketplaceStore,
      secretCodec: new PlainTextSecretCodec(),
    });
    vi.spyOn(marketplace, "configure").mockRejectedValue(
      new MarketplaceError("marketplace_unavailable", "Marketplace request failed.", status),
    );
    const app = createTestServer([apiKeyProvider], { marketplace }).createApp();
    const response = await app.request("/api/marketplace", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "secret" }),
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      error: { code: "marketplace_unavailable", message: "Marketplace request failed." },
    });
  });

  it("serves default Marketplace discovery through the same-origin API", async () => {
    const database = new SqliteRuntimeDatabase(":memory:");
    requestDatabases.push(database);
    const marketplace = new MarketplaceService({
      catalog: createCatalogStore([apiKeyProvider]),
      store: database.marketplaceStore,
      secretCodec: new PlainTextSecretCodec(),
    });
    vi.spyOn(marketplace, "getDefaultDiscovery").mockResolvedValue({
      version: 1,
      name: "Default",
      actions: ["example.echo"],
    });
    const app = createTestServer([apiKeyProvider], { marketplace }).createApp();

    const response = await app.request("/api/marketplace/discovery");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      version: 1,
      name: "Default",
      actions: ["example.echo"],
    });
  });

  it("rejects connections for providers unavailable in the current runtime", async () => {
    const app = createTestServer([catalogOnlyProvider]).createApp();

    const response = await app.request("/api/connections/catalog_only", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "secret" } }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "provider_unavailable",
        message: "Catalog Only is not available in this runtime.",
      },
    });
  });

  it("rejects OAuth authorization for providers unavailable in the current runtime", async () => {
    const app = createTestServer([catalogOnlyOAuthProvider]).createApp();

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_catalog_only" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "provider_unavailable",
        message: "OAuth Catalog Only is not available in this runtime.",
      },
    });
  });

  it("rejects Console OAuth management without an admin token when runtime authentication is enabled", async () => {
    const app = createTestServer([oauthProvider], { auth: { runtimeToken: "runtime-secret" } }).createApp();
    const configured = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "client", clientSecret: "secret" }),
    });
    expect(configured.status).toBe(403);
    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_example", connectionName: "work" }),
    });
    expect(response.status).toBe(403);
  });

  it("starts console OAuth with a connection-scoped client", async () => {
    const app = createTestServer([oauthProvider], {
      allowedCustomOAuth: ["oauth_example"],
      secretCodec: new AesGcmSecretCodec("test-encryption-key"),
    }).createApp();

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "oauth_example",
        connectionName: "work",
        clientId: "connection-client-id",
        clientSecret: "connection-client-secret",
        requestedScopes: ["read"],
        secretExtra: { appBearerToken: "connection-app-token" },
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { authorizationUrl: string; state: string };
    const authorizationUrl = new URL(body.authorizationUrl);
    expect(authorizationUrl.searchParams.get("client_id")).toBe("connection-client-id");
    expect(authorizationUrl.searchParams.get("scope")).toBe("read");
    expect(body.state).toEqual(expect.any(String));
  });

  it("reports when connection-scoped OAuth clients are available to the console", async () => {
    const availableApp = createTestServer([oauthProvider], {
      allowedCustomOAuth: ["oauth_example"],
      secretCodec: new AesGcmSecretCodec("test-encryption-key"),
    }).createApp();
    const unavailableApp = createTestServer([oauthProvider], {
      allowedCustomOAuth: ["oauth_example"],
    }).createApp();

    const availableResponse = await availableApp.request("/api/oauth/configs");
    const unavailableResponse = await unavailableApp.request("/api/oauth/configs");

    await expect(availableResponse.json()).resolves.toMatchObject([
      { service: "oauth_example", customClientAvailable: true },
    ]);
    await expect(unavailableResponse.json()).resolves.toMatchObject([
      { service: "oauth_example", customClientAvailable: false },
    ]);
  });

  it("rejects custom OAuth clients outside the deployment allowlist", async () => {
    const app = createTestServer([oauthProvider], {
      secretCodec: new AesGcmSecretCodec("test-encryption-key"),
    }).createApp();

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "oauth_example",
        clientId: "connection-client-id",
        clientSecret: "connection-client-secret",
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "oauth_custom_app_not_allowed" },
    });
  });

  it("requires encrypted state storage for an allowed custom OAuth client", async () => {
    const app = createTestServer([oauthProvider], {
      allowedCustomOAuth: ["oauth_example"],
    }).createApp();

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "oauth_example",
        clientId: "connection-client-id",
        clientSecret: "connection-client-secret",
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "oauth_custom_app_encryption_required" },
    });
  });

  it("returns invalid input for an incomplete custom OAuth client", async () => {
    const app = createTestServer([oauthProvider], {
      allowedCustomOAuth: ["oauth_example"],
      secretCodec: new AesGcmSecretCodec("test-encryption-key"),
    }).createApp();

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "oauth_example",
        clientId: "connection-client-id",
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_input",
        message: "clientSecret is required.",
      },
    });
  });

  it("keeps console OAuth without client fields on the global OAuth config", async () => {
    const app = createTestServer([oauthProvider]).createApp();
    const config = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "global-client-id", clientSecret: "global-client-secret" }),
    });
    expect(config.status).toBe(200);

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_example" }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      authorizationUrl: expect.stringContaining("client_id=global-client-id"),
    });
  });

  it("configures a safe OAuth scope subset through the public API", async () => {
    const app = createTestServer([oauthProvider]).createApp();
    const config = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client-id",
        clientSecret: "client-secret",
        requestedScopes: ["read"],
      }),
    });

    expect(config.status).toBe(200);
    await expect(config.json()).resolves.toMatchObject({
      requestedScopes: ["read"],
      effectiveScopes: ["read"],
    });

    const authorization = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_example" }),
    });
    const body = (await authorization.json()) as { authorizationUrl: string };

    expect(authorization.status).toBe(200);
    expect(new URL(body.authorizationUrl).searchParams.get("scope")).toBe("read");
  });

  it.each([["malformed", "read"]])(
    "rejects %s requested scopes through the public API",
    async (_case, requestedScopes) => {
      const app = createTestServer([oauthProvider]).createApp();
      const response = await app.request("/api/oauth/configs/oauth_example", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "client-id", clientSecret: "client-secret", requestedScopes }),
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_input" } });
    },
  );

  it.each([{ requestedScopes: [] }, { requestedScopes: ["admin"] }])(
    "passes explicit scopes through the public API: %j",
    async ({ requestedScopes }) => {
      const app = createTestServer([oauthProvider]).createApp();
      const response = await app.request("/api/oauth/configs/oauth_example", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "client-id", clientSecret: "client-secret", requestedScopes }),
      });
      expect(response.status).toBe(200);
      const authorization = await app.request("/api/oauth/authorizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ service: "oauth_example" }),
      });
      expect(authorization.status).toBe(200);
      expect(new URL((await authorization.json()).authorizationUrl).searchParams.get("scope")).toBe(
        requestedScopes.join(" ") || null,
      );
    },
  );

  it("stores a per-provider redirect URI override through the public API and reports it", async () => {
    const app = createTestServer([oauthProvider]).createApp();
    const config = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client-id",
        clientSecret: "client-secret",
        redirectUri: "app://oauth/callback",
      }),
    });

    expect(config.status).toBe(200);
    await expect(config.json()).resolves.toMatchObject({
      redirectUri: "app://oauth/callback",
      expectedRedirectUri: "app://oauth/callback",
    });
    await expect((await app.request("/api/oauth/configs")).json()).resolves.toMatchObject([
      { service: "oauth_example", redirectUri: "app://oauth/callback" },
    ]);

    const authorization = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_example" }),
    });
    const body = (await authorization.json()) as { authorizationUrl: string };

    expect(authorization.status).toBe(200);
    expect(new URL(body.authorizationUrl).searchParams.get("redirect_uri")).toBe("app://oauth/callback");
  });

  it.each([
    ["not an absolute URL", "oauth/callback", "redirectUri must be an absolute URL."],
    ["a javascript URL", "javascript:alert(1)", "redirectUri scheme is not allowed."],
    ["not a string", 42, "redirectUri must be a string."],
    ["null", null, "redirectUri must be a string."],
  ])("rejects a redirect URI override that is %s through the public API", async (_case, redirectUri, message) => {
    const app = createTestServer([oauthProvider]).createApp();
    const response = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "client-id", clientSecret: "client-secret", redirectUri }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: { code: "invalid_input", message } });
    await expect((await app.request("/api/oauth/configs")).json()).resolves.toMatchObject([
      { service: "oauth_example", configured: false, redirectUri: null },
    ]);
  });

  // A redirect URI on the authorization request belongs to a connection-scoped
  // client; it must never redirect the stored client's authorization code.
  it.each([
    ["custom OAuth apps are disabled", {}, "oauth_custom_app_not_allowed"],
    [
      "custom OAuth apps are enabled",
      { allowedCustomOAuth: ["oauth_example"], secretCodec: new AesGcmSecretCodec("test-encryption-key") },
      "invalid_input",
    ],
  ])("does not pair an authorization redirect URI with the stored client when %s", async (_case, options, code) => {
    const app = createTestServer([oauthProvider], options).createApp();
    await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "global-client-id", clientSecret: "global-client-secret" }),
    });

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_example", redirectUri: "https://elsewhere.example/callback" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code } });
  });

  it("carries a connection-scoped OAuth client's own redirect URI on its authorize URL", async () => {
    const app = createTestServer([oauthProvider], {
      allowedCustomOAuth: ["oauth_example"],
      secretCodec: new AesGcmSecretCodec("test-encryption-key"),
    }).createApp();

    const response = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "oauth_example",
        clientId: "connection-client-id",
        clientSecret: "connection-client-secret",
        redirectUri: "app://oauth/callback",
      }),
    });
    const body = (await response.json()) as { authorizationUrl: string };

    expect(response.status).toBe(200);
    const authorizationUrl = new URL(body.authorizationUrl);
    expect(authorizationUrl.searchParams.get("client_id")).toBe("connection-client-id");
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe("app://oauth/callback");
  });

  it("lists providers without action schemas and serves full schemas per action", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        actions: [
          {
            id: "example.echo",
            service: "example",
            name: "echo",
            description: "Echo the input.",
            operationType: "read",
            requiredScopes: [],
            providerPermissions: [],
            inputSchema: { type: "object", properties: { message: { type: "string" } } },
            outputSchema: { type: "object", properties: { message: { type: "string" } } },
          },
        ],
      },
    ]).createApp();

    const listResponse = await app.request("/api/providers");
    const listed = (await listResponse.json()) as Array<{
      service: string;
      actions: Array<Record<string, unknown>>;
    }>;
    const listedAction = listed[0]?.actions[0];

    expect(listedAction).toBeDefined();
    expect(listedAction).not.toHaveProperty("inputSchema");
    expect(listedAction).not.toHaveProperty("outputSchema");
    expect(listedAction).toHaveProperty("id");
    expect(listedAction).toHaveProperty("execution");
    expect(listed[0]).toMatchObject({ scenario: "developer" });

    const actionResponse = await app.request(`/api/actions/${String(listedAction?.id)}`);
    await expect(actionResponse.json()).resolves.toHaveProperty("inputSchema");
  });

  it("localizes all provider metadata endpoints without changing action schemas or credential keys", async () => {
    const provider: ProviderDefinition = {
      ...apiKeyProvider,
      service: "tencent_meeting_mcp",
      displayName: "Tencent Meeting MCP",
      categories: ["Communication"],
      auth: [{ type: "api_key", label: "Tencent Meeting Token", placeholder: "Paste your token" }],
      actions: [
        {
          id: "tencent_meeting_mcp.echo",
          service: "tencent_meeting_mcp",
          name: "echo",
          description: "Echo",
          operationType: "read",
          requiredScopes: [],
          providerPermissions: [],
          inputSchema: { type: "string", description: "Original schema" },
          outputSchema: { type: "string" },
        },
      ],
    };
    const app = createTestServer([provider]).createApp();
    const headers = { "accept-language": "zh-CN" };
    const english = await app.request("/api/providers?locale=en", { headers });
    const englishBody = await english.json();
    const chinese = await app.request("/api/providers", {
      headers: { ...headers, "if-none-match": english.headers.get("etag")! },
    });
    expect(chinese.status).toBe(200);
    expect(chinese.headers.get("content-language")).toBe("zh-CN");
    expect(chinese.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
    expect(chinese.headers.get("cache-control")).toBe("private, no-store");
    expect(english.headers.get("content-language")).toBe("en");
    expect(englishBody[0].displayName).toBe("Tencent Meeting MCP");
    await expect(chinese.json()).resolves.toMatchObject([
      {
        service: provider.service,
        displayName: "腾讯会议 MCP",
        categories: ["Communication"],
        categoryDisplayNames: { Communication: "沟通" },
        setup: [{ fields: [{ key: "apiKey", label: "腾讯会议 Token" }] }],
      },
    ]);
    const revalidated = await app.request("/api/providers?locale=zh-CN", {
      headers: { "if-none-match": chinese.headers.get("etag")! },
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("content-language")).toBe("zh-CN");
    const detail = await (await app.request(`/api/providers/${provider.service}?locale=zh-CN`)).json();
    expect(detail.displayName).toBe("腾讯会议 MCP");
    expect(detail.actions[0].inputSchema).toEqual(provider.actions[0]!.inputSchema);
    expect(detail.actions[0].outputSchema).toEqual(provider.actions[0]!.outputSchema);
    expect(detail.auth[0]).toMatchObject({ type: "api_key", label: "腾讯会议 Token" });
    await expect((await app.request("/v1/providers", { headers })).json()).resolves.toMatchObject({
      data: [
        {
          service: provider.service,
          displayName: "腾讯会议 MCP",
          categories: [{ id: "Communication", displayName: "沟通" }],
        },
      ],
    });
    await expect(
      (await app.request(`/v1/providers/${provider.service}/setup`, { headers })).json(),
    ).resolves.toMatchObject({
      data: {
        service: provider.service,
        auth: [{ type: "api_key", fields: [{ key: "apiKey", label: "腾讯会议 Token", required: true, secret: true }] }],
      },
    });
    await expect((await app.request("/api/providers?locale=fr", { headers })).json()).resolves.toEqual(englishBody);
  });

  it("answers /api/providers conditional requests with 304 when the ETag matches", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();

    const first = await app.request("/api/providers");
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(etag).toMatch(/^W\//);

    const revalidated = await app.request("/api/providers", {
      headers: { "if-none-match": etag ?? "" },
    });
    expect(revalidated.status).toBe(304);
    expect(await revalidated.text()).toBe("");
    expect(revalidated.headers.get("etag")).toBe(etag);

    const stale = await app.request("/api/providers", {
      headers: { "if-none-match": 'W/"deadbeef"' },
    });
    expect(stale.status).toBe(200);
  });

  // Runtimes that compress on egress themselves opt out via compressApiResponses
  // (see src/server/cloudflare.ts); everyone else must keep getting gzip here.
  it("compresses /api/* JSON by default for clients that advertise gzip", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();

    const compressed = await app.request("/api/providers", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(compressed.status).toBe(200);
    expect(compressed.headers.get("content-encoding")).toBe("gzip");

    const bytes = await compressed.arrayBuffer();
    expect([...new Uint8Array(bytes.slice(0, 2))]).toEqual([0x1f, 0x8b]);
    const decoded = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();

    const plain = await app.request("/api/providers");
    expect(plain.headers.get("content-encoding")).toBeNull();
    await expect(plain.json()).resolves.toEqual(decoded);
  });

  it("serves catalog and standard connection errors without opening a port", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();

    const catalogResponse = await app.request("/api/providers/example?locale=en");
    expect(catalogResponse.headers.get("cache-control")).toBe("private, no-store");
    expect(catalogResponse.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
    await expect(catalogResponse.json()).resolves.toMatchObject({
      service: "example",
      displayName: "Example",
    });

    const connectionResponse = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: {} }),
    });

    expect(connectionResponse.status).toBe(400);
    expect(connectionResponse.headers.get("cache-control")).toBe("no-store");
    await expect(connectionResponse.json()).resolves.toEqual({
      error: {
        code: "invalid_input",
        message: "apiKey is required.",
      },
    });
  });

  it("rejects malformed JSON request bodies", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        actions: [echoAction],
      },
    ]).createApp();

    const connection = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(connection.status).toBe(400);
    await expect(connection.json()).resolves.toEqual({
      error: {
        code: "invalid_json",
        message: "Request body must be valid JSON.",
      },
    });

    const action = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(action.status).toBe(400);
    await expect(action.json()).resolves.toEqual({
      success: false,
      message: "Request body must be valid JSON.",
      data: null,
      errorCode: "invalid_json",
      meta: {},
    });

    const proxy = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(proxy.status).toBe(400);
    await expect(proxy.json()).resolves.toEqual({
      success: false,
      message: "Request body must be valid JSON.",
      data: null,
      errorCode: "invalid_json",
      meta: { service: "example" },
    });
  });

  it("accepts case-insensitive JSON media types when disconnecting a named connection", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();
    for (const [connectionName, apiKey] of [
      ["default", "default-key"],
      ["work", "work-key"],
    ]) {
      await app.request("/api/connections/example", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authType: "api_key", connectionName, values: { apiKey } }),
      });
    }

    const response = await app.request("/api/connections/example", {
      method: "DELETE",
      headers: { "content-type": "Application/JSON; Charset=UTF-8" },
      body: JSON.stringify({ connectionName: "work" }),
    });

    expect(response.status).toBe(200);
    // Without `revoke: true` the delete leaves the provider's grant alone, as it always has.
    await expect(response.json()).resolves.toMatchObject({
      connectionName: "work",
      configured: false,
      revoked: "skipped",
    });
    const connections = (await (await app.request("/api/connections")).json()) as Array<{ connectionName: string }>;
    expect(connections.map((connection) => connection.connectionName)).toEqual(["default"]);

    // `revoke: true` asks for the grant to end; a provider that declares no revocation endpoint
    // cannot, and says so, while the delete still happens.
    const asked = await app.request("/api/connections/example", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectionName: "default", revoke: true }),
    });
    expect(asked.status).toBe(200);
    await expect(asked.json()).resolves.toMatchObject({
      connectionName: "default",
      configured: false,
      revoked: "unsupported",
    });
    expect(await (await app.request("/api/connections")).json()).toEqual([]);
  });

  it("rejects JSON request bodies that are not objects", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        actions: [echoAction],
      },
    ]).createApp();

    for (const body of ["null", "[]", '"text"']) {
      const response = await app.request("/v1/actions/example.echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        success: false,
        message: "Request body must be a JSON object.",
        data: null,
        errorCode: "invalid_json",
        meta: {},
      });
    }
  });

  it("does not expose internal error messages to HTTP callers", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        actions: [echoAction],
      },
    ]).createApp();

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "internal_error",
      message: "Action execution failed unexpectedly.",
      meta: {
        actionId: "example.echo",
        auditPersisted: true,
      },
    });
  });

  it("requires local bearer tokens when configured", async () => {
    const app = createTestServer([apiKeyProvider], {
      auth: { adminToken: "local-token", runtimeToken: "runtime-token" },
    }).createApp();

    expect((await app.request("/health")).status).toBe(200);

    const unauthorized = await app.request("/api/providers/example");
    expect(unauthorized.status).toBe(401);
    await expect(unauthorized.json()).resolves.toEqual({
      error: {
        code: "unauthorized",
        message: "A valid local bearer token is required.",
      },
    });

    const authorized = await app.request("/api/providers/example", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(authorized.status).toBe(200);
    await expect(authorized.json()).resolves.toMatchObject({
      service: "example",
    });

    const runtimeUnauthorized = await app.request("/v1/actions", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(runtimeUnauthorized.status).toBe(401);
    await expect(runtimeUnauthorized.json()).resolves.toEqual({
      success: false,
      message: "A valid local bearer token is required.",
      data: null,
      errorCode: "unauthorized",
      meta: {},
    });

    const runtimeAuthorized = await app.request("/v1/actions", {
      headers: { authorization: "Bearer runtime-token" },
    });
    expect(runtimeAuthorized.status).toBe(200);

    const adminActionRun = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "authorization": "Bearer local-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ input: {} }),
    });
    expect(adminActionRun.status).toBe(404);
  });

  it("accepts JWT access tokens alongside existing runtime tokens", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const storedToken = await runtimeTokens.createToken("Stored client");
    const verifyRuntimeJwt = vi.fn(async (token: string) => token === "jwt-access-token");
    const app = createTestServer([apiKeyProvider], {
      auth: {
        adminToken: "local-token",
        runtimeToken: "runtime-token",
        verifyRuntimeJwt,
      },
      runtimeTokens,
    }).createApp();

    expect((await app.request("/v1/actions")).status).toBe(401);
    expect(
      (
        await app.request("/v1/actions", {
          headers: { authorization: "Bearer jwt-access-token" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/mcp/tools", {
          headers: { authorization: "Bearer jwt-access-token" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/providers/example", {
          headers: { authorization: "Bearer jwt-access-token" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request("/v1/actions", {
          headers: { authorization: "Bearer runtime-token" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/v1/actions", {
          headers: { authorization: `Bearer ${storedToken.token}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/v1/actions", {
          headers: { authorization: "Bearer invalid-token" },
        })
      ).status,
    ).toBe(401);
  });

  it("requires authentication when JWT is the only configured runtime credential", async () => {
    const app = createTestServer([apiKeyProvider], {
      auth: {
        adminToken: "local-token",
        verifyRuntimeJwt: async (token) => token === "jwt-access-token",
      },
    }).createApp();

    expect((await app.request("/v1/actions")).status).toBe(401);
    expect(
      (
        await app.request("/v1/actions", {
          headers: { authorization: "Bearer jwt-access-token" },
        })
      ).status,
    ).toBe(200);
  });

  it("serves API routes when static routes are disabled", async () => {
    const app = createTestServer([apiKeyProvider], { staticRoot: false }).createApp();

    expect((await app.request("/health")).status).toBe(200);
    const provider = await app.request("/api/providers/example");
    expect(provider.status).toBe(200);
    await expect(provider.json()).resolves.toMatchObject({
      service: "example",
    });
  });

  it("does not serve static fallback responses for missing v1 routes", async () => {
    const staticRoot = await createTestStaticRoot();
    try {
      const app = createTestServer([apiKeyProvider], { staticRoot }).createApp();

      const response = await app.request("/v1/does-not-exist");

      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({
        error: {
          code: "not_found",
          message: "Not found.",
        },
      });
    } finally {
      await rm(staticRoot, { recursive: true, force: true });
    }
  });

  it("accepts OAuth client secret extra fields", async () => {
    const app = createTestServer([oauthProvider]).createApp();

    const response = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client-id",
        clientSecret: "client-secret",
        secretExtra: {
          appBearerToken: "app-token",
        },
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      service: "oauth_example",
      configured: true,
      clientId: "client-id",
    });
    expect(body).not.toHaveProperty("secretExtra");
    expect(JSON.stringify(body)).not.toContain("app-token");
  });

  it("deletes OAuth client configs", async () => {
    const app = createTestServer([oauthProvider]).createApp();

    const config = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client-id",
        clientSecret: "client-secret",
      }),
    });
    expect(config.status).toBe(200);

    const deleted = await app.request("/api/oauth/configs/oauth_example", { method: "DELETE" });
    expect(deleted.status).toBe(200);
    await expect(deleted.json()).resolves.toEqual({
      service: "oauth_example",
      configured: false,
    });

    const configs = await app.request("/api/oauth/configs");
    expect(configs.status).toBe(200);
    await expect(configs.json()).resolves.toMatchObject([
      {
        service: "oauth_example",
        configured: false,
        clientId: null,
      },
    ]);
  });

  it("logs connection and OAuth steps without credential values", async () => {
    const { entries, logger } = createTestLogger();
    const app = createTestServer([apiKeyProvider, oauthProvider], { logger }).createApp();

    const connection = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authType: "api_key",
        connectionName: "work",
        values: {
          apiKey: "example-key",
        },
      }),
    });
    expect(connection.status).toBe(200);

    const config = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "oauth-client-id",
        clientSecret: "oauth-client-secret",
        secretExtra: {
          appBearerToken: "app-token",
        },
      }),
    });
    expect(config.status).toBe(200);

    const authorization = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        service: "oauth_example",
        connectionName: "work",
      }),
    });
    expect(authorization.status).toBe(200);

    const callback = await app.request("/oauth/callback?state=missing-state&code=secret-code");
    expect(callback.status).toBe(400);

    expect(entries).toEqual(
      expect.arrayContaining([
        {
          level: "info",
          fields: expect.objectContaining({
            service: "example",
            authType: "api_key",
            connectionName: "work",
          }),
          message: "connection started",
        },
        {
          level: "info",
          fields: expect.objectContaining({
            service: "example",
            authType: "api_key",
            connectionName: "work",
          }),
          message: "connection completed",
        },
        {
          level: "info",
          fields: expect.objectContaining({
            service: "oauth_example",
            connectionName: "work",
          }),
          message: "oauth authorization started",
        },
        {
          level: "info",
          fields: expect.objectContaining({
            service: "oauth_example",
            connectionName: "work",
            authorizationHost: "example.com",
            redirectUri: "http://localhost:3000/oauth/callback",
          }),
          message: "oauth authorization created",
        },
        {
          level: "info",
          fields: expect.objectContaining({
            hasState: true,
            hasCode: true,
          }),
          message: "oauth callback received",
        },
        {
          level: "warn",
          fields: expect.objectContaining({
            errorCode: "invalid_oauth_state",
            hasState: true,
            hasCode: true,
          }),
          message: "oauth callback failed",
        },
      ]),
    );
    const logOutput = JSON.stringify(entries);
    expect(logOutput).not.toContain("example-key");
    expect(logOutput).not.toContain("oauth-client-secret");
    expect(logOutput).not.toContain("app-token");
    expect(logOutput).not.toContain("missing-state");
    expect(logOutput).not.toContain("secret-code");
  });

  it("logs action runs without input and output values", async () => {
    const { entries, logger } = createTestLogger();
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        logger,
        providerLoader: new EchoProviderLoader(),
      },
    ).createApp();

    const connection = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    expect(connection.status).toBe(200);

    const run = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: {
          message: "secret-message",
          nested: {
            token: "secret-token",
          },
        },
      }),
    });
    expect(run.status).toBe(200);

    expect(entries).toEqual(
      expect.arrayContaining([
        {
          level: "info",
          fields: expect.objectContaining({
            actionId: "example.echo",
            service: "example",
            caller: "http",
          }),
          message: "action run started",
        },
        {
          level: "info",
          fields: expect.objectContaining({
            actionId: "example.echo",
            service: "example",
            caller: "http",
            ok: true,
            executionId: expect.any(String),
            durationMs: expect.any(Number),
          }),
          message: "action run completed",
        },
      ]),
    );
    const logOutput = JSON.stringify(entries);
    expect(logOutput).not.toContain("example-key");
    expect(logOutput).not.toContain("secret-message");
    expect(logOutput).not.toContain("secret-token");
  });

  it("propagates HTTP request cancellation to action execution", async () => {
    const controller = new AbortController();
    let executionStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      executionStarted = resolve;
    });
    let executionSignal: AbortSignal | undefined;
    const providerLoader = new ActionProviderLoader(async (_input, context) => {
      executionSignal = context.signal;
      executionStarted?.();
      await new Promise<void>((_resolve, reject) => {
        if (!context.signal) {
          reject(new Error("request signal missing"));
          return;
        }
        context.signal.addEventListener("abort", () => reject(new Error("request aborted")), { once: true });
      });
      return { ok: true, output: {} };
    });
    const runs = new MemoryRunLogStore();
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      providerLoader,
      runs,
    }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const request = new Request("http://localhost/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
      signal: controller.signal,
    });

    const responsePromise = app.fetch(request);
    await started;
    controller.abort();
    const response = await responsePromise;

    expect(executionSignal?.aborted).toBe(true);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "execution_cancelled",
    });
    await expect(runs.list()).resolves.toMatchObject({
      items: [expect.objectContaining({ caller: "http", ok: false, errorCode: "execution_cancelled" })],
    });
  });

  it("propagates HTTP request cancellation to credential validation", async () => {
    const controller = new AbortController();
    let validationStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      validationStarted = resolve;
    });
    let validationSignal: AbortSignal | undefined;
    const { entries, logger } = createTestLogger();
    const providerLoader = new HangingCredentialValidatorLoader((signal) => {
      validationSignal = signal;
      validationStarted?.();
    });
    const app = createTestServer([apiKeyProvider], { logger, providerLoader }).createApp();
    const request = new Request("http://localhost/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
      signal: controller.signal,
    });

    const responsePromise = app.fetch(request);
    await started;
    controller.abort();
    const response = await responsePromise;

    expect(validationSignal?.aborted).toBe(true);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "connection_cancelled",
        message: "Credential validation was cancelled.",
      },
    });
    expect(entries).toContainEqual({
      level: "info",
      fields: expect.objectContaining({ errorCode: "connection_cancelled" }),
      message: "connection cancelled",
    });
    expect(entries).not.toContainEqual(
      expect.objectContaining({
        level: "warn",
        message: "connection failed",
      }),
    );
    const connections = await app.request("/api/connections");
    await expect(connections.json()).resolves.toEqual([]);
  });

  it("logs failed action runs with error codes", async () => {
    const { entries, logger } = createTestLogger();
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        actionPolicy: new LocalActionPolicyService({
          blockedActions: ["example.echo"],
        }),
        logger,
        providerLoader: new EchoProviderLoader(),
      },
    ).createApp();

    const run = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: {
          message: "secret-message",
        },
      }),
    });
    expect(run.status).toBe(400);

    expect(entries).toEqual(
      expect.arrayContaining([
        {
          level: "warn",
          fields: expect.objectContaining({
            actionId: "example.echo",
            service: "example",
            caller: "http",
            ok: false,
            errorCode: "action_blocked",
            executionId: expect.any(String),
            durationMs: expect.any(Number),
          }),
          message: "action run failed",
        },
      ]),
    );
    expect(JSON.stringify(entries)).not.toContain("secret-message");
  });

  it("does not copy secret credential fields into fallback connection profiles", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        auth: [
          {
            type: "api_key",
            extraFields: [
              {
                key: "workspaceId",
                label: "Workspace ID",
                inputType: "text",
                required: true,
                secret: false,
              },
              {
                key: "signingSecret",
                label: "Signing Secret",
                inputType: "password",
                required: true,
                secret: true,
              },
            ],
          },
        ],
      },
    ]).createApp();

    const connection = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authType: "api_key",
        values: {
          apiKey: "example-key",
          workspaceId: "workspace-123",
          signingSecret: "secret-token",
        },
      }),
    });
    expect(connection.status).toBe(200);
    const body = await connection.json();
    expect(body).toMatchObject({
      profile: {
        accountId: "example:workspaceId:workspace-123",
      },
    });
    expect(JSON.stringify(body)).not.toContain("secret-token");
  });

  it("serves the web console shell for deep frontend routes", async () => {
    const staticRoot = await createTestStaticRoot();
    try {
      const app = createTestServer([apiKeyProvider], { staticRoot }).createApp();

      const response = await app.request("/providers/github");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      await expect(response.text()).resolves.toContain('<div id="root"></div>');
    } finally {
      await rm(staticRoot, { recursive: true, force: true });
    }
  });

  it("does not serve the console shell for API and docs routes", async () => {
    const staticRoot = await createTestStaticRoot();
    try {
      const app = createTestServer([apiKeyProvider], { staticRoot }).createApp();

      expect((await app.request("/api/missing")).status).toBe(404);
      expect((await app.request("/v1/missing")).status).toBe(404);
      expect((await app.request("/mcp/missing")).status).toBe(404);
      expect((await app.request("/oauth/missing")).status).toBe(404);
      await expect((await app.request("/docs")).text()).resolves.not.toContain('<div id="root"></div>');
      expect((await app.request("/openapi.json")).headers.get("content-type")).toContain("application/json");
    } finally {
      await rm(staticRoot, { recursive: true, force: true });
    }
  });

  it("documents provider proxy requests in OpenAPI", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();

    const response = await app.request("/openapi.json");
    const document = (await response.json()) as { paths: Record<string, unknown> };

    expect(document.paths["/v1/proxy/{service}"]).toMatchObject({
      post: {
        summary: "Proxy one provider API request.",
      },
    });
  });

  it("documents action run audit queries in OpenAPI", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();
    const document = (await (await app.request("/openapi.json")).json()) as {
      paths: Record<
        string,
        {
          get?: { parameters?: Array<{ name: string }> };
          post?: {
            responses?: Record<
              string,
              { content?: { "application/json"?: { schema?: { properties?: Record<string, unknown> } } } }
            >;
          };
        }
      >;
      components: {
        schemas: {
          ConnectionSummary: { properties: Record<string, unknown>; required: string[] };
          RunLog: { properties: Record<string, unknown> };
        };
      };
    };

    expect(document.paths["/api/runs/{id}"]?.get).toBeDefined();
    expect(document.paths["/api/runs/stats"]?.get?.parameters?.map(({ name }) => name)).toEqual([
      "days",
      "timeZone",
      "scope",
    ]);
    expect(document.paths["/api/runs"]?.get?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "actionId" }),
        expect.objectContaining({ name: "caller" }),
        expect.objectContaining({ name: "ok" }),
      ]),
    );
    expect(document.components.schemas.RunLog.properties).toMatchObject({
      connectionId: expect.any(Object),
      outputSummary: expect.any(Object),
    });
    expect(document.components.schemas.ConnectionSummary).toMatchObject({
      properties: { id: expect.any(Object) },
      required: expect.arrayContaining(["id"]),
    });
    expect(document.paths["/v1/actions/{actionId}"]?.post?.responses).toMatchObject({
      200: {
        content: {
          "application/json": {
            schema: {
              properties: {
                meta: {
                  required: ["executionId", "actionId", "auditPersisted"],
                  properties: {
                    executionId: expect.any(Object),
                    actionId: expect.any(Object),
                    auditPersisted: expect.any(Object),
                  },
                },
              },
            },
          },
        },
      },
      409: expect.any(Object),
    });
  });

  it("documents every /v1 and /api route the app serves", async () => {
    const app = createTestServer([apiKeyProvider, oauthProvider]).createApp();
    const document = (await (await app.request("/openapi.json")).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };

    // The served document is the SDK/CLI contract for these routes: a route
    // added without a path entry, or a documented path that no longer exists,
    // is invisible to every client that reads the document. Operations are read
    // from the path item itself (excluding its non-operation fields) so the
    // comparison covers every HTTP method without a method list to maintain.
    const isServedPath = (path: string) => path.startsWith("/v1") || path.startsWith("/api");
    const pathItemFields = new Set(["$ref", "summary", "description", "servers", "parameters"]);
    const documented = new Set<string>();
    for (const [path, operations] of Object.entries(document.paths)) {
      if (!isServedPath(path)) continue;
      for (const method of Object.keys(operations)) {
        if (pathItemFields.has(method) || method.startsWith("x-")) continue;
        documented.add(`${method.toUpperCase()} ${path}`);
      }
    }

    const registered = new Set(
      app.routes
        .filter((route) => route.method !== "ALL" && isServedPath(route.path))
        .map((route) => `${route.method} ${route.path.replaceAll(/:([A-Za-z0-9_]+)(?:\{[^}]+\})?/gu, "{$1}")}`),
    );

    expect(registered.size).toBeGreaterThanOrEqual(20);
    expect(documented.size).toBeGreaterThanOrEqual(20);
    expect([...registered].filter((route) => !documented.has(route))).toEqual([]);
    expect([...documented].filter((route) => !registered.has(route))).toEqual([]);
  });

  it("rejects non-POST MCP requests", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();

    for (const method of ["DELETE", "GET"]) {
      const response = await app.request("/mcp", { method });

      expect(response.status).toBe(405);
      await expect(response.json()).resolves.toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed.",
        },
        id: null,
      });
    }
  });

  it.each([
    ["legacy", "legacy"],
    ["auto", "modern"],
  ] as const)("serves MCP clients using %s protocol negotiation", async (mode, expectedEra) => {
    const app = createTestServer([apiKeyProvider]).createApp();
    const fetcher: typeof fetch = async (input, init) => app.fetch(new Request(input, init));
    const transport = new StreamableHTTPClientTransport(new URL("https://connect.test/mcp"), { fetch: fetcher });
    const client = new Client({ name: "connect-server-test", version: "0.0.0" }, { versionNegotiation: { mode } });

    try {
      await client.connect(transport);
      expect(client.getProtocolEra()).toBe(expectedEra);
      await expect(client.listTools()).resolves.toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ name: "execute_action" })]),
      });
    } finally {
      await client.close();
    }
  });

  it.each(["success", "error"])("returns a large MCP %s payload once in compact mode", async (outcome) => {
    const output = {
      messages: Array.from({ length: 28 }, (_, index) => ({ id: index, body: "x".repeat(270_000) })),
    };
    const error = { code: "provider_error", message: "Synthetic failure", details: output };
    const execute = vi.fn(async () => (outcome === "success" ? { ok: true, output } : { ok: false, error }));
    const app = createTestServer(
      [{ ...apiKeyProvider, authTypes: ["no_auth"], auth: [{ type: "no_auth" }], actions: [echoAction] }],
      { providerLoader: new ActionProviderLoader(execute), mcpOutputMode: "compact" },
    ).createApp();
    const responseSizes: number[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const response = await app.fetch(new Request(input, init));
      responseSizes.push((await response.clone().arrayBuffer()).byteLength);
      return response;
    };
    const client = new Client({ name: "single-result-test", version: "0.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost:3000/mcp"), { fetch: fetcher }));
      const result = await client.callTool({
        name: "execute_action",
        arguments: { actionId: "example.echo", input: { message: "read" } },
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(result.content).toEqual([
        {
          type: "text",
          text:
            outcome === "success"
              ? "The complete result is available in structuredContent."
              : "provider_error: Synthetic failure",
        },
      ]);
      expect(Boolean(result.isError)).toBe(outcome === "error");
      expect(result.structuredContent).toMatchObject({
        ...(outcome === "success" ? { ok: true, data: output } : { ok: false, error }),
        executionId: expect.any(String),
      });
      // Allow for protocol framing while rejecting a second serialized copy of the payload.
      const payloadBytes = Buffer.byteLength(JSON.stringify(result.structuredContent));
      expect(Math.max(...responseSizes)).toBeLessThan(payloadBytes + 4_096);
    } finally {
      await client.close();
    }
  });

  it("shows a provider error on the OAuth callback as a page, not JSON", async () => {
    const app = createTestServer([apiKeyProvider], { auth: { adminToken: "local-token" } }).createApp();

    const response = await app.request(
      "/oauth/callback?error=invalid_scope&error_description=The+requested+scope+is+invalid.&state=example-state",
    );
    const html = await response.text();

    expect(response.status, html).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("Authorization not completed");
    expect(html).toContain("<code>invalid_scope</code>");
    // No result origin is configured, so the page posts nothing to its opener.
    expect(html).not.toContain("postMessage");
  });

  it("posts a cancelled authorization to the configured opener origin only, and never completes it later", async () => {
    const app = createTestServer([oauthProvider], {
      oauthResultOrigins: ["https://console.example.com"],
      oauthCloseDelaySeconds: 2,
    }).createApp();
    const config = await app.request("/api/oauth/configs/oauth_example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "client-id",
        clientSecret: "client-secret",
        secretExtra: { appBearerToken: "app-token" },
      }),
    });
    expect(config.status).toBe(200);
    const authorization = await app.request("/api/oauth/authorizations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "oauth_example" }),
    });
    const { state } = (await authorization.json()) as { state: string };

    const callback = await app.request(`/oauth/callback?error=access_denied&state=${state}`);
    const html = await callback.text();

    expect(callback.status, html).toBe(200);
    expect(callback.headers.get("content-type")).toContain("text/html");
    expect(html).toContain("Authorization cancelled");
    const result = JSON.stringify({ type: "oauth.refused", status: "cancelled", code: "access_denied", state });
    expect(html).toContain(`const result=${result}`);
    expect(html).toContain('for(const origin of ["https://console.example.com"])');
    expect(html).toContain("window.opener.postMessage(result,origin)");
    expect(html).not.toMatch(/postMessage\([^)]*"\*"/);
    // The refusal page honours the configured close delay like the completion page.
    expect(html).toContain("let remaining=2;");

    // A duplicate refusal for a state no longer pending (here: already
    // refused; equally, already completed by another callback) still gets the
    // page, but claims nothing about that authorization to the opener.
    const duplicate = await app.request(`/oauth/callback?error=access_denied&state=${state}`);
    const duplicateHtml = await duplicate.text();
    expect(duplicate.status, duplicateHtml).toBe(200);
    expect(duplicateHtml).toContain("Authorization cancelled");
    expect(duplicateHtml).not.toContain("postMessage");
    expect(duplicateHtml).not.toContain(state);

    // A refused authorization can never be completed afterwards.
    const late = await app.request(`/oauth/callback?state=${state}&code=example-code`);
    expect(late.status).toBe(400);
    await expect(late.json()).resolves.toMatchObject({ error: { code: "invalid_oauth_state" } });
  });

  it("accepts the shared OAuth callback route without a service path segment", async () => {
    const app = createTestServer([apiKeyProvider], { auth: { adminToken: "local-token" } }).createApp();

    const response = await app.request("/oauth/callback?state=missing&code=example-code");

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_oauth_state",
        message: "OAuth state is missing or expired.",
      },
    });
  });

  it.each([undefined, 0, 3])(
    "lists OAuth connections after the callback completes with close delay %s",
    async (oauthCloseDelaySeconds) => {
      const app = createTestServer([oauthProvider], { oauthCloseDelaySeconds }).createApp();
      const config = await app.request("/api/oauth/configs/oauth_example", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "client-id",
          clientSecret: "client-secret",
          secretExtra: {
            appBearerToken: "app-token",
          },
        }),
      });
      expect(config.status).toBe(200);
      const authorization = await app.request("/api/oauth/authorizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ service: "oauth_example" }),
      });
      expect(authorization.status).toBe(200);
      const { state } = (await authorization.json()) as { state: string };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ access_token: "access-token", token_type: "Bearer" })),
      );

      const callback = await app.request(`/oauth/callback?state=${state}&code=example-code`);
      const callbackText = await callback.text();

      expect(callback.status, callbackText).toBe(200);
      expect(callbackText).toContain("BroadcastChannel");
      expect(callbackText).toContain('"type":"oauth.completed"');
      expect(callbackText).toContain('"service":"oauth_example"');
      expect(callbackText).not.toContain("window.opener");
      expect(callbackText).not.toContain('postMessage(message,"*"');
      expect(callbackText).toContain("Connection complete");
      expect(callbackText).toContain("Close this window to continue where you started.");
      expect(callbackText).not.toContain("OOMOL Connect");
      expect(callbackText).toContain("card");
      expect(callbackText).toContain("badge");
      expect(callbackText).toContain(`Automatically closing in ${oauthCloseDelaySeconds ?? 5} seconds.`);
      expect(callbackText).toContain(`let remaining=${oauthCloseDelaySeconds ?? 5};`);
      expect(callbackText).toContain("setTimeout");
      expect(callbackText).toContain("window.close()");
      const connections = await app.request("/api/connections");
      expect(connections.status).toBe(200);
      await expect(connections.json()).resolves.toMatchObject([
        {
          service: "oauth_example",
          authType: "oauth2",
          configured: true,
        },
      ]);
    },
  );

  it("keeps the console shell public while protecting admin APIs", async () => {
    const staticRoot = await createTestStaticRoot();
    try {
      const app = createTestServer([apiKeyProvider], {
        staticRoot,
        auth: { adminToken: "local-token" },
      }).createApp();

      expect((await app.request("/overview")).status).toBe(200);
      const consoleScript = await app.request("/assets/console.js");
      expect(consoleScript.status).toBe(200);
      expect(consoleScript.headers.get("cache-control")).not.toBe("no-store");
      expect((await app.request("/api/providers")).status).toBe(401);
      expect((await app.request("/docs")).status).toBe(401);
      expect((await app.request("/api/providers")).headers.get("cache-control")).toBe("no-store");

      const authorized = await app.request("/api/providers", {
        headers: { authorization: "Bearer local-token" },
      });
      expect(authorized.status).toBe(200);
      expect(authorized.headers.get("set-cookie")).toContain("oomol_connect_admin_session=");
      expect(authorized.headers.get("set-cookie")).not.toContain("local-token");
      expect(authorized.headers.get("set-cookie")).toContain("Max-Age=2592000");

      const logout = await app.request("/api/auth/logout", { method: "POST" });
      expect(logout.status).toBe(200);
      expect(logout.headers.get("set-cookie")).toContain("oomol_connect_admin_session=;");
      expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    } finally {
      await rm(staticRoot, { recursive: true, force: true });
    }
  });

  it("reports local admin auth session state", async () => {
    const app = createTestServer([apiKeyProvider], {
      auth: { adminToken: "local-token" },
    }).createApp();

    const unauthenticated = await app.request("/api/auth/session");
    expect(unauthenticated.status).toBe(200);
    await expect(unauthenticated.json()).resolves.toEqual({
      adminAuthConfigured: true,
      authenticated: false,
    });

    const bearer = await app.request("/api/auth/session", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(bearer.status).toBe(200);
    expect(bearer.headers.get("set-cookie")).toContain("oomol_connect_admin_session=");
    expect(bearer.headers.get("set-cookie")).not.toContain("local-token");
    await expect(bearer.json()).resolves.toEqual({
      adminAuthConfigured: true,
      authenticated: true,
    });

    const lowercaseBearer = await app.request("/api/auth/session", {
      headers: { authorization: "bearer local-token" },
    });
    expect(lowercaseBearer.status).toBe(200);
    expect(lowercaseBearer.headers.get("set-cookie")).toContain("oomol_connect_admin_session=");
    expect(lowercaseBearer.headers.get("set-cookie")).not.toContain("local-token");
    await expect(lowercaseBearer.json()).resolves.toEqual({
      adminAuthConfigured: true,
      authenticated: true,
    });

    const authorized = await app.request("/api/providers", {
      headers: { authorization: "Bearer local-token" },
    });
    const cookie = authorized.headers.get("set-cookie")?.split(";")[0] ?? "";
    const cookieSession = await app.request("/api/auth/session", {
      headers: { cookie },
    });
    expect(cookieSession.status).toBe(200);
    await expect(cookieSession.json()).resolves.toEqual({
      adminAuthConfigured: true,
      authenticated: true,
    });
  });

  it("expires local admin auth sessions", async () => {
    const issuedAt = Date.parse("2026-07-03T00:00:00.000Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(issuedAt);
    const app = createTestServer([apiKeyProvider], {
      auth: { adminToken: "local-token" },
    }).createApp();

    const authorized = await app.request("/api/providers", {
      headers: { authorization: "Bearer local-token" },
    });
    const cookie = authorized.headers.get("set-cookie")?.split(";")[0] ?? "";

    now.mockReturnValue(issuedAt + 2_592_000_000 + 1);
    const expiredSession = await app.request("/api/auth/session", {
      headers: { cookie },
    });

    expect(expiredSession.status).toBe(200);
    await expect(expiredSession.json()).resolves.toEqual({
      adminAuthConfigured: true,
      authenticated: false,
    });
  });

  it("reports no local admin auth requirement when no admin token is configured", async () => {
    const app = createTestServer([apiKeyProvider]).createApp();

    const response = await app.request("/api/auth/session");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      adminAuthConfigured: false,
      authenticated: true,
    });
  });

  it("does not accept the admin token for stored runtime token access", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const app = createTestServer([apiKeyProvider], {
      auth: { adminToken: "local-token" },
      runtimeTokens,
    }).createApp();

    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: {
        "authorization": "Bearer local-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Claude Desktop",
        allowedActions: [" example.* ", "example.*"],
        blockedActions: ["example.delete"],
        allowedProxies: [" example ", "example"],
      }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as { token: string; record: RuntimeTokenRecord };

    const adminTokenRuntimeCall = await app.request("/v1/actions", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(adminTokenRuntimeCall.status).toBe(401);

    const runtimeTokenCall = await app.request("/v1/actions", {
      headers: { authorization: `Bearer ${createdBody.token}` },
    });
    expect(runtimeTokenCall.status).toBe(200);

    // A case-insensitive scheme widens the scheme only, never the auth scope.
    const lowercaseRuntimeTokenCall = await app.request("/v1/actions", {
      headers: { authorization: `bearer ${createdBody.token}` },
    });
    expect(lowercaseRuntimeTokenCall.status).toBe(200);

    const lowercaseAdminTokenRuntimeCall = await app.request("/v1/actions", {
      headers: { authorization: "bearer local-token" },
    });
    expect(lowercaseAdminTokenRuntimeCall.status).toBe(401);
  });

  it("manages runtime tokens and gates runtime API calls after one is created", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const app = createTestServer([apiKeyProvider], { runtimeTokens, auth: { adminToken: "local-token" } }).createApp();

    const initiallyOpen = await app.request("/v1/actions");
    expect(initiallyOpen.status).toBe(200);

    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Claude Desktop",
        allowedActions: [" example.* ", "example.*"],
        blockedActions: ["example.delete"],
        allowedProxies: [" example ", "example"],
      }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as { token: string; record: RuntimeTokenRecord };
    expect(createdBody.token).toMatch(/^oct_/);
    expect(createdBody.record).toMatchObject({
      name: "Claude Desktop",
      allowedActions: ["example.*"],
      blockedActions: ["example.delete"],
      allowedProxies: ["example"],
      allowedConnections: [],
    });
    expect(JSON.stringify(createdBody.record)).not.toContain(createdBody.token);

    const listed = await app.request("/api/runtime-tokens", { headers: { authorization: "Bearer local-token" } });
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject([
      {
        id: createdBody.record.id,
        name: "Claude Desktop",
        allowedActions: ["example.*"],
        blockedActions: ["example.delete"],
        allowedProxies: ["example"],
        allowedConnections: [],
      },
    ]);

    const updated = await app.request(`/api/runtime-tokens/${createdBody.record.id}`, {
      method: "PUT",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        allowedActions: ["example.echo"],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [],
      }),
    });
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({
      allowedActions: ["example.echo"],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: [],
    });

    const unauthorized = await app.request("/v1/actions");
    expect(unauthorized.status).toBe(401);

    const unauthorizedActionRun = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    expect(unauthorizedActionRun.status).toBe(401);

    const authorized = await app.request("/v1/actions", {
      headers: { authorization: `Bearer ${createdBody.token}` },
    });
    expect(authorized.status).toBe(200);

    const revoked = await app.request(`/api/runtime-tokens/${createdBody.record.id}`, {
      headers: { authorization: "Bearer local-token" },
      method: "DELETE",
    });
    expect(revoked.status).toBe(200);
    await expect(revoked.json()).resolves.toEqual({ id: createdBody.record.id, revoked: true });

    const listedAfterRevoke = await app.request("/api/runtime-tokens", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(listedAfterRevoke.status).toBe(200);
    await expect(listedAfterRevoke.json()).resolves.toEqual([]);

    const reopened = await app.request("/v1/actions", {
      headers: { authorization: `Bearer ${createdBody.token}` },
    });
    expect(reopened.status).toBe(200);
  });

  it("reads and replaces Runtime policy without changing deployment rules", async () => {
    const runtimePolicyStore = new MemoryRuntimePolicyStore();
    const app = createTestServer([apiKeyProvider], {
      actionPolicy: new LocalActionPolicyService({ blockedActions: ["example.dangerous"] }),
      runtimePolicyStore,
    }).createApp();
    const rules = {
      allowedActions: [" example.* ", "example.*"],
      blockedActions: ["example.echo"],
      allowedProxies: ["example"],
      blockedProxies: [],
    };

    const updated = await app.request("/api/runtime-policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(rules),
    });
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({
      deployment: { blockedActions: ["example.dangerous"] },
      runtime: { ...rules, allowedActions: ["example.*"] },
    });
    expect(runtimePolicyStore.writes).toBe(1);
    expect(runtimePolicyStore.reads).toBe(0);

    const read = await app.request("/api/runtime-policy");
    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({
      deployment: { blockedActions: ["example.dangerous"] },
      runtime: { ...rules, allowedActions: ["example.*"] },
    });
    expect(runtimePolicyStore.reads).toBe(1);
  });

  it("validates Runtime policy input and rejects oversized bodies", async () => {
    const app = createTestServer([apiKeyProvider], {
      runtimePolicyStore: new MemoryRuntimePolicyStore(),
    }).createApp();
    const invalid = await app.request("/api/runtime-policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        allowedActions: ["example*"],
        blockedActions: [],
        allowedProxies: [],
        blockedProxies: [],
      }),
    });
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({ error: { code: "invalid_input" } });

    const oversized = await app.request("/api/runtime-policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ padding: "x".repeat(256 * 1024) }),
    });
    expect(oversized.status).toBe(413);
    await expect(oversized.json()).resolves.toMatchObject({ error: { code: "payload_too_large" } });

    const invalidToken = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Invalid", allowedActions: ["example*"], blockedActions: [] }),
    });
    expect(invalidToken.status).toBe(400);
    const oversizedToken = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Large", padding: "x".repeat(256 * 1024) }),
    });
    expect(oversizedToken.status).toBe(413);
  });

  it("applies a tightened Runtime policy before replaying an idempotent response", async () => {
    let executions = 0;
    const runtimePolicyStore = new MemoryRuntimePolicyStore();
    const idempotency = new MemoryIdempotencyStore();
    const claim = vi.spyOn(idempotency, "claim");
    const runs = new MemoryRunLogStore();
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      runtimePolicyStore,
      idempotency,
      runs,
      providerLoader: new ActionProviderLoader(async (input, context) => {
        executions += 1;
        await context.getCredential("example");
        return { ok: true, output: input };
      }),
    }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const request = {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "runtime-tightening" },
      body: JSON.stringify({ input: { message: "hello" } }),
    };
    expect((await app.request("/v1/actions/example.echo", request)).status).toBe(200);

    await app.request("/api/runtime-policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        allowedActions: [],
        blockedActions: ["example.echo"],
        allowedProxies: [],
        blockedProxies: [],
      }),
    });
    const denied = await app.request("/v1/actions/example.echo", request);
    expect(denied.status).toBe(400);
    await expect(denied.json()).resolves.toMatchObject({ errorCode: "action_blocked" });
    expect(executions).toBe(1);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(runtimePolicyStore.reads).toBe(2);
    expect((await runs.list()).items[0]).toMatchObject({
      policy: { allowed: false, checks: [{ source: "runtime", outcome: "block_match" }] },
    });
  });

  it("applies stored token action policy and records the token id", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const runs = new MemoryRunLogStore();
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      runtimeTokens,
      runs,
      providerLoader: new EchoProviderLoader(),
    }).createApp();
    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Read only",
        allowedActions: ["example.*"],
        blockedActions: ["example.echo"],
      }),
    });
    const token = (await created.json()) as { token: string; record: RuntimeTokenRecord };
    expect(token.record.allowedProxies).toEqual([]);

    const denied = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "authorization": `Bearer ${token.token}`, "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    expect(denied.status).toBe(400);
    await expect(denied.json()).resolves.toMatchObject({ errorCode: "action_blocked" });
    await expect(runs.list()).resolves.toMatchObject({
      items: [
        {
          runtimeTokenId: token.record.id,
          policy: {
            allowed: false,
            checks: [{ source: "token", outcome: "block_match", rule: "example.echo" }],
          },
        },
      ],
    });
  });

  it("enforces stored token connection scope on HTTP actions, proxies, and runtime discovery", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      runtimeTokens,
      auth: { adminToken: "local-token" },
      providerLoader: new ProxyProviderLoader(),
    }).createApp();
    const defaultConnectionResponse = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "default-key" } }),
    });
    const defaultConnection = (await defaultConnectionResponse.json()) as { id: string };
    const workConnectionResponse = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        authType: "api_key",
        connectionName: "work",
        values: { apiKey: "work-key" },
      }),
    });
    const workConnection = (await workConnectionResponse.json()) as { id: string };
    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Work only",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: ["example"],
        allowedConnections: [workConnection.id],
      }),
    });
    const token = (await created.json()) as { token: string };
    const authorize = { authorization: `Bearer ${token.token}` };

    const omitted = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { ...authorize, "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    const hidden = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { ...authorize, "content-type": "application/json" },
      body: JSON.stringify({ input: {}, connectionName: "default" }),
    });
    const ungrantedMissing = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { ...authorize, "content-type": "application/json" },
      body: JSON.stringify({ input: {}, connectionName: "ghost" }),
    });
    expect(omitted.status).toBe(403);
    expect(hidden.status).toBe(403);
    expect(ungrantedMissing.status).toBe(403);
    await expect(omitted.json()).resolves.toMatchObject({ errorCode: "connection_not_allowed" });
    await expect(hidden.json()).resolves.toMatchObject({ errorCode: "connection_not_allowed" });
    await expect(ungrantedMissing.json()).resolves.toMatchObject({ errorCode: "connection_not_allowed" });

    const allowed = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        ...authorize,
        "content-type": "application/json",
        "x-oo-connector-alias": "work",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    });
    expect(allowed.status).toBe(200);

    const omittedProxy = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { ...authorize, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    });
    const allowedProxy = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: {
        ...authorize,
        "content-type": "application/json",
        "x-oo-connector-alias": "work",
      },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    });
    expect(omittedProxy.status).toBe(403);
    await expect(omittedProxy.json()).resolves.toMatchObject({ errorCode: "connection_not_allowed" });
    expect(allowedProxy.status).toBe(200);

    const apps = await app.request("/v1/apps", { headers: authorize });
    expect(apps.status).toBe(200);
    const appsBody = (await apps.json()) as { data: Array<{ alias: string }> };
    expect(appsBody.data.map((app) => app.alias)).toEqual(["work"]);

    const byService = await app.request("/v1/apps/services/example", { headers: authorize });
    expect(byService.status).toBe(200);
    const byServiceBody = (await byService.json()) as { data: Array<{ alias: string }> };
    expect(byServiceBody.data.map((app) => app.alias)).toEqual(["work"]);

    const authenticated = await app.request("/v1/apps/authenticated?service=example", { headers: authorize });
    expect(authenticated.status).toBe(200);
    await expect(authenticated.json()).resolves.toMatchObject({ data: ["example"] });

    const grantedMissingCreated = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Work and ghost",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [workConnection.id, "deleted-connection-id"],
      }),
    });
    const grantedMissingToken = (await grantedMissingCreated.json()) as {
      token: string;
      record: { allowedConnections: string[] };
    };
    expect(grantedMissingToken.record.allowedConnections).toEqual([workConnection.id, "deleted-connection-id"]);
    const grantedMissing = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "authorization": `Bearer ${grantedMissingToken.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ input: {}, connectionName: "ghost" }),
    });
    expect(grantedMissing.status).toBe(403);
    await expect(grantedMissing.json()).resolves.toMatchObject({ errorCode: "connection_not_allowed" });

    const adminConnections = await app.request("/api/connections", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(adminConnections.status).toBe(200);
    const listed = (await adminConnections.json()) as Array<{ id: string; connectionName: string }>;
    expect(listed.map((connection) => connection.connectionName).sort()).toEqual(["default", "work"]);
    expect(listed.map((connection) => connection.id).sort()).toEqual([defaultConnection.id, workConnection.id].sort());

    const guide = await app.request("/api/actions/example.echo/agent.md", {
      headers: { authorization: "Bearer local-token" },
    });
    expect(guide.status).toBe(200);
    expect(await guide.text()).toContain("## Current Connection");
  });

  it("preserves admin, bootstrap, JWT, and unrestricted token connection access", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const verifyRuntimeJwt = vi.fn(async (token: string) => token === "jwt-access-token");
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      auth: {
        adminToken: "local-token",
        runtimeToken: "bootstrap-token",
        verifyRuntimeJwt,
      },
      runtimeTokens,
      providerLoader: new EchoProviderLoader(),
    }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: {
        "authorization": "Bearer local-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "default-key" } }),
    });
    const restricted = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: {
        "authorization": "Bearer local-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Work only",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: ["ungranted-connection-id"],
      }),
    });
    const unrestricted = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: {
        "authorization": "Bearer local-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Unrestricted",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [],
      }),
    });
    const restrictedToken = (await restricted.json()) as { token: string };
    const unrestrictedToken = (await unrestricted.json()) as { token: string };
    const runDefault = async (authorization: string): Promise<number> => {
      const response = await app.request("/v1/actions/example.echo", {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({ input: {} }),
      });
      return response.status;
    };

    expect(await runDefault(`Bearer ${restrictedToken.token}`)).toBe(403);
    expect(await runDefault("Bearer local-token")).toBe(200);
    expect(await runDefault("Bearer bootstrap-token")).toBe(200);
    expect(await runDefault("Bearer jwt-access-token")).toBe(200);
    expect(await runDefault(`Bearer ${unrestrictedToken.token}`)).toBe(200);
  });

  it("rejects token policy updates that omit allowedConnections", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const app = createTestServer([apiKeyProvider], { runtimeTokens, auth: { adminToken: "local-token" } }).createApp();
    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Work only",
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: ["connection-id"],
      }),
    });
    const token = (await created.json()) as { record: { id: string } };
    const omitted = await app.request(`/api/runtime-tokens/${token.record.id}`, {
      method: "PUT",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({ allowedActions: [], blockedActions: [], allowedProxies: [] }),
    });
    expect(omitted.status).toBe(400);
    await expect(omitted.json()).resolves.toMatchObject({ error: { code: "invalid_input" } });
    const listed = await app.request("/api/runtime-tokens", { headers: { authorization: "Bearer local-token" } });
    expect(listed.status).toBe(200);
    await expect(listed.json()).resolves.toMatchObject([{ allowedConnections: ["connection-id"] }]);
  });

  it("returns an idempotency conflict when different stored tokens reuse one key", async () => {
    let executions = 0;
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      runtimeTokens,
      auth: { adminToken: "local-token" },
      providerLoader: new ActionProviderLoader(async (input, context) => {
        executions += 1;
        await context.getCredential("example");
        return { ok: true, output: input };
      }),
    }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const createToken = async (name: string): Promise<string> => {
      const response = await app.request("/api/runtime-tokens", {
        method: "POST",
        headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      return ((await response.json()) as { token: string }).token;
    };
    const tokenA = await createToken("Token A");
    const tokenB = await createToken("Token B");
    const request = (token: string) => ({
      method: "POST",
      headers: {
        "authorization": `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": "shared-key",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    });

    expect((await app.request("/v1/actions/example.echo", request(tokenA))).status).toBe(200);
    const conflict = await app.request("/v1/actions/example.echo", request(tokenB));
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({ errorCode: "idempotency_key_conflict" });
    expect(executions).toBe(1);
  });

  it("does not replay legacy unscoped records to stored tokens and allows them after expiry", async () => {
    let executions = 0;
    const idempotency = new MemoryIdempotencyStore();
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const input = { message: "hello" };
    const seedLegacy = async (key: string, expiresAt: string): Promise<void> => {
      const keyHash = hashIdempotencyKey(key);
      const requestHash = hashActionRequest({
        actionId: "example.echo",
        connectionName: "default",
        input,
      });
      await idempotency.claim({
        keyHash,
        requestHash,
        claimId: `claim-${key}`,
        now: "2026-07-19T00:00:00.000Z",
        expiresAt,
      });
      await idempotency.complete({
        keyHash,
        requestHash,
        claimId: `claim-${key}`,
        response: {
          status: 200,
          body: { success: true, message: "OK", data: { legacySecret: true }, meta: {} },
        },
        expiresAt,
      });
    };
    await seedLegacy("legacy-live", "2099-01-01T00:00:00.000Z");
    await seedLegacy("legacy-expired", "2026-07-19T00:00:01.000Z");
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      idempotency,
      runtimeTokens,
      providerLoader: new ActionProviderLoader(async (value, context) => {
        executions += 1;
        await context.getCredential("example");
        return { ok: true, output: value };
      }),
    }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Stored token" }),
    });
    const token = ((await created.json()) as { token: string }).token;
    const request = (key: string) => ({
      method: "POST",
      headers: {
        "authorization": `Bearer ${token}`,
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({ input }),
    });

    const conflict = await app.request("/v1/actions/example.echo", request("legacy-live"));
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).not.toContain("legacySecret");
    expect(executions).toBe(0);

    expect((await app.request("/v1/actions/example.echo", request("legacy-expired"))).status).toBe(200);
    expect(executions).toBe(1);
  });

  it("does not read policy storage for unrelated routes and fails closed when a policy read fails", async () => {
    const runtimePolicyStore = new MemoryRuntimePolicyStore();
    const providerLoader = new ActionProviderLoader(async (input) => ({ ok: true, output: input }));
    const loadExecutor = vi.spyOn(providerLoader, "loadActionExecutor");
    const loadProxyExecutor = vi.spyOn(providerLoader, "loadProxyExecutor");
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      runtimePolicyStore,
      providerLoader,
    }).createApp();

    expect((await app.request("/health")).status).toBe(200);
    expect((await app.request("/api/connections")).status).toBe(200);
    expect(runtimePolicyStore.reads).toBe(0);

    runtimePolicyStore.get = async () => {
      runtimePolicyStore.reads += 1;
      throw new Error("database unavailable");
    };
    const failed = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({ errorCode: "internal_error" });
    expect((await app.request("/api/runtime-policy")).status).toBe(500);
    expect((await app.request("/api/actions/example.echo/agent.md")).status).toBe(500);
    const proxy = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    });
    expect(proxy.status).toBe(500);
    expect(runtimePolicyStore.reads).toBe(4);
    expect(loadExecutor).not.toHaveBeenCalled();
    expect(loadProxyExecutor).not.toHaveBeenCalled();
  });

  it("stores redacted run log summaries for HTTP action execution", async () => {
    const runs = new MemoryRunLogStore();
    const server = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        providerLoader: new EchoProviderLoader(),
        runs,
      },
    );
    const app = server.createApp();

    const connectedResponse = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const connected = (await connectedResponse.json()) as { id: string };

    const longQuery = "a".repeat(600);
    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: {
          query: longQuery,
          apiKey: "secret-key",
          nested: { password: "secret-password" },
        },
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      meta: {
        actionId: "example.echo",
        executionId: expect.any(String),
        auditPersisted: true,
      },
    });
    await expect(runs.list()).resolves.toMatchObject({
      items: [
        {
          actionId: "example.echo",
          caller: "http",
          ok: true,
          connectionId: connected.id,
          connectionProfile: {
            accountId: "example-account",
            displayName: "Example Account",
            grantedScopes: [],
          },
          inputSummary: {
            query: `${"a".repeat(256)}[truncated]`,
            apiKey: "[redacted]",
            nested: { password: "[redacted]" },
          },
          outputSummary: {
            query: `${"a".repeat(256)}[truncated]`,
            apiKey: "[redacted]",
            nested: { password: "[redacted]" },
          },
        },
      ],
    });
  });

  it("hides caller-named input paths in the HTTP run log and keeps them from the action", async () => {
    const runs = new MemoryRunLogStore();
    const { entries, logger } = createTestLogger();
    const received: unknown[] = [];
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      received.push(input);
      await context.getCredential("example");
      return { ok: true, output: { greeting: "Signed in as alice@example.com", echoed: input } };
    });
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      logger,
      providerLoader,
      runs,
    }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const input = {
      task: "Open the dashboard",
      sensitiveData: { x_login: "alice@example.com", x_site: "example.com" },
    };

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input, redactInputPaths: ["/sensitiveData/x_login", "/missing/path"] }),
    });

    expect(response.status).toBe(200);
    expect(received).toEqual([input]);
    const [run] = (await runs.list()).items;
    expect(run).toMatchObject({
      inputSummary: {
        task: "Open the dashboard",
        sensitiveData: { x_login: "[redacted]", x_site: "example.com" },
      },
      outputSummary: {
        greeting: "[redacted]",
        echoed: { task: "Open the dashboard", sensitiveData: { x_login: "[redacted]", x_site: "example.com" } },
      },
    });
    expect(JSON.stringify(run)).not.toContain("alice@example.com");
    expect(JSON.stringify(entries)).not.toContain("alice@example.com");

    const unlisted = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input }),
    });

    expect(unlisted.status).toBe(200);
    expect((await runs.list()).items[0]).toMatchObject({
      inputSummary: { sensitiveData: { x_login: "alice@example.com" } },
      outputSummary: { greeting: "Signed in as alice@example.com" },
    });
  });

  it("hides a listed value that the action moves out of its input", async () => {
    const runs = new MemoryRunLogStore();
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      await context.getCredential("example");
      const payload = input as { sensitiveData: Record<string, unknown>; movedPin?: unknown };
      const login = payload.sensitiveData.x_login;
      payload.movedPin = payload.sensitiveData.x_pin;
      delete payload.sensitiveData.x_login;
      delete payload.sensitiveData.x_pin;
      return { ok: true, output: { moved: login } };
    });
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], { providerLoader, runs }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        input: { sensitiveData: { x_login: "alice@example.com", x_pin: 7731 } },
        redactInputPaths: ["/sensitiveData/x_login", "/sensitiveData/x_pin"],
      }),
    });

    expect(response.status).toBe(200);
    const [run] = (await runs.list()).items;
    expect(run).toMatchObject({
      inputSummary: { sensitiveData: { x_login: "[redacted]", x_pin: "[redacted]" } },
      outputSummary: { moved: "[redacted]" },
    });
    expect(JSON.stringify(run)).not.toContain("alice@example.com");
    expect(JSON.stringify(run)).not.toContain("7731");
  });

  it.each([
    { name: "a string", redactInputPaths: "/sensitiveData/x_login" },
    { name: "null", redactInputPaths: null },
    { name: "a non-string entry", redactInputPaths: ["/sensitiveData/x_login", 7] },
    { name: "too many entries", redactInputPaths: Array.from({ length: 65 }, (_, index) => `/field${index}`) },
    { name: "an entry that is no JSON Pointer", redactInputPaths: ["sensitiveData/x_login"] },
  ])("rejects a redactInputPaths list with $name before dispatching an action", async ({ redactInputPaths }) => {
    let executions = 0;
    const runs = new MemoryRunLogStore();
    const providerLoader = new ActionProviderLoader(async (input) => {
      executions += 1;
      return { ok: true, output: input };
    });
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], { providerLoader, runs }).createApp();

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "invalid-redaction" },
      body: JSON.stringify({ input: { sensitiveData: { x_login: "alice@example.com" } }, redactInputPaths }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "invalid_input",
      meta: { actionId: "example.echo" },
    });
    expect(executions).toBe(0);
    expect((await runs.list()).items).toHaveLength(0);
  });

  it("keeps the idempotency fingerprint independent of redactInputPaths", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      executions += 1;
      await context.getCredential("example");
      return { ok: true, output: input };
    });
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], { providerLoader }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const headers = { "content-type": "application/json", "idempotency-key": "redaction-fingerprint" };
    const input = { sensitiveData: { x_login: "alice@example.com" } };

    const first = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers,
      body: JSON.stringify({ input, redactInputPaths: ["/sensitiveData/x_login"] }),
    });
    const firstBody = await first.json();
    const withoutList = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers,
      body: JSON.stringify({ input }),
    });
    const otherList = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers,
      body: JSON.stringify({ input, redactInputPaths: ["/sensitiveData"] }),
    });

    expect(first.status).toBe(200);
    expect(withoutList.status).toBe(200);
    expect(otherList.status).toBe(200);
    await expect(withoutList.json()).resolves.toEqual(firstBody);
    await expect(otherList.json()).resolves.toEqual(firstBody);
    expect(executions).toBe(1);
  });

  it("returns action results when audit persistence fails", async () => {
    const runs = new MemoryRunLogStore(new Error("audit unavailable"));
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader: new EchoProviderLoader(), runs },
    ).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { message: "hello" } }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { message: "hello" },
      meta: { executionId: expect.any(String), auditPersisted: false },
    });
  });

  it("passes local transit files to action executors", async () => {
    const rootDir = await createTempDir();
    try {
      const app = createTestServer(
        [
          {
            ...apiKeyProvider,
            actions: [echoAction],
          },
        ],
        {
          providerLoader: new TransitEchoProviderLoader(),
          transitFiles: createTestTransitFiles(rootDir),
        },
      ).createApp();

      await app.request("/api/connections/example", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
      });

      const response = await app.request("/v1/actions/example.echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: {} }),
      });

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({
        success: true,
        data: {
          fileId: expect.stringMatching(/^[a-f0-9]{32}\.txt$/),
          downloadUrl: expect.stringContaining("http://localhost:3000/api/files/"),
          sizeBytes: 13,
        },
      });

      const download = await app.request(new URL(body.data.downloadUrl).pathname);
      expect(download.status).toBe(200);
      await expect(download.text()).resolves.toBe("from executor");
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("creates named connections and runs actions with aliases", async () => {
    const runs = new MemoryRunLogStore();
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        providerLoader: new EchoProviderLoader(),
        runs,
      },
    ).createApp();

    const connection = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authType: "api_key",
        connectionName: "work",
        values: { apiKey: "work-key" },
      }),
    });
    expect(connection.status).toBe(200);
    await expect(connection.json()).resolves.toMatchObject({
      service: "example",
      connectionName: "work",
      default: false,
    });

    const run = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-oo-connector-alias": "work",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    });
    expect(run.status).toBe(200);
    await expect(run.json()).resolves.toMatchObject({
      success: true,
      data: { message: "hello" },
    });
    await expect(runs.list()).resolves.toMatchObject({
      items: [
        {
          connectionProfile: {
            displayName: "Example Account",
          },
        },
      ],
    });
  });

  it("renders agent guides with current connection and provider permissions", async () => {
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [
            {
              ...echoAction,
              requiredScopes: ["messages.read"],
              providerPermissions: ["messages:read"],
            },
          ],
        },
      ],
      {
        providerLoader: new EchoProviderLoader(),
      },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    const response = await app.request("/api/actions/example.echo/agent.md");

    expect(response.status).toBe(200);
    const markdown = await response.text();
    expect(markdown).toContain("## Current Connection");
    expect(markdown).toContain("Example Account");
    expect(markdown).toContain("`example-account`");
    expect(markdown).toContain("`messages:read`");
  });

  it("renders agent.md request examples against the configured public origin", async () => {
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }], {
      publicOrigin: "https://connector.example.com",
    }).createApp();

    const response = await app.request("/api/actions/example.echo/agent.md");

    expect(response.status).toBe(200);
    const markdown = await response.text();
    expect(markdown).toContain("curl -s https://connector.example.com/v1/actions/example.echo \\");
    expect(markdown).toContain('fetch("https://connector.example.com/v1/actions/example.echo"');
    expect(markdown).not.toContain("localhost");
  });

  it("returns connection errors for action agent.md instead of 500", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        actions: [echoAction],
      },
    ]).createApp();

    const missing = await app.request("/api/actions/example.echo/agent.md?connectionName=work");
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: {
        code: "connection_not_found",
      },
    });

    const invalid = await app.request("/api/actions/example.echo/agent.md?connectionName=bad name");
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({
      error: {
        code: "invalid_connection_name",
      },
    });
  });

  it("renders markdown descriptions and escapes union type separators in parameter tables", async () => {
    const app = createTestServer([
      {
        ...apiKeyProvider,
        actions: [
          {
            ...echoAction,
            description: "Echo **input**.\n\n- Supports markdown descriptions.",
            inputSchema: {
              type: "object",
              properties: {
                cc: {
                  anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
                  description: "Cc recipients.\n\n- Use **email** addresses.\n- Accepts multiple values.",
                },
              },
            },
          },
        ],
      },
    ]).createApp();

    const response = await app.request("/api/actions/example.echo/agent.md");

    expect(response.status).toBe(200);
    const markdown = await response.text();
    expect(markdown).toContain("Echo **input**.\n\n- Supports markdown descriptions.");
    expect(markdown).toContain("| `cc` | No       | `string \\| array` |");
    expect(markdown).toContain(
      "- `cc`\n\n  Cc recipients.\n\n  - Use **email** addresses.\n  - Accepts multiple values.",
    );
    expect(markdown).not.toContain("| `cc` | No       | `string | array` |");
  });

  it("applies local action policy before executing HTTP actions", async () => {
    const runs = new MemoryRunLogStore();
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        actionPolicy: new LocalActionPolicyService({
          blockedActions: ["example.echo"],
        }),
        providerLoader: new EchoProviderLoader(),
        runs,
      },
    ).createApp();

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "action_blocked",
    });
    await expect(runs.list()).resolves.toMatchObject({
      items: [
        {
          actionId: "example.echo",
          ok: false,
          errorCode: "action_blocked",
        },
      ],
    });
  });

  it("serves the public v1 runtime catalog and action envelope", async () => {
    const actionWithFollowUp: ActionDefinition = {
      ...echoAction,
      followUpActions: ["example.follow_up"],
    };
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [actionWithFollowUp, followUpAction],
        },
      ],
      {
        providerLoader: new EchoProviderLoader(),
      },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    const apiActions = await app.request("/api/actions");
    expect(apiActions.status).toBe(200);
    expect(apiActions.headers.get("cache-control")).toBe("private, no-store");

    const apiAction = await app.request("/api/actions/example.echo");
    expect(apiAction.status).toBe(200);
    expect(apiAction.headers.get("cache-control")).toBe("private, no-store");

    const providers = await app.request("/v1/providers");
    expect(providers.status).toBe(200);
    expect(providers.headers.get("cache-control")).toBe("no-store");
    expect(providers.headers.get("cloudflare-cdn-cache-control")).toBeNull();
    await expect(providers.json()).resolves.toMatchObject({
      success: true,
      data: [
        {
          service: "example",
          displayName: "Example",
          categories: [{ id: "Developer Tools", displayName: "Developer Tools" }],
          authTypes: ["api_key"],
        },
      ],
    });

    const actionServices = await app.request("/v1/actions");
    expect(actionServices.status).toBe(200);
    expect(actionServices.headers.get("cache-control")).toBe("no-store");
    expect(actionServices.headers.get("cloudflare-cdn-cache-control")).toBeNull();
    await expect(actionServices.json()).resolves.toMatchObject({
      success: true,
      data: [{ service: "example" }],
    });

    const actions = await app.request("/v1/actions?service=example");
    expect(actions.status).toBe(200);
    expect(actions.headers.get("cache-control")).toBe("no-store");
    expect(actions.headers.get("cloudflare-cdn-cache-control")).toBeNull();
    await expect(actions.json()).resolves.toMatchObject({
      success: true,
      data: [
        {
          id: "example.echo",
          service: "example",
          operationType: "write",
          followUpActions: [{ actionId: "example.follow_up" }],
        },
        {
          id: "example.follow_up",
          service: "example",
          followUpActions: [],
        },
      ],
    });

    const apiSearch = await app.request("/api/actions/search?q=echo");
    expect(apiSearch.status).toBe(200);
    expect(apiSearch.headers.get("cache-control")).toBe("no-store");
    const apiSearchResults = (await apiSearch.json()) as Array<{
      id: string;
      service: string;
      name: string;
      authenticated: boolean;
      inputSchema: Record<string, unknown>;
      outputSchema: Record<string, unknown>;
    }>;
    expect(apiSearchResults[0]).toMatchObject({
      id: "example.echo",
      service: "example",
      name: "echo",
      authenticated: true,
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    });

    const runtimeSearch = await app.request("/v1/actions/search?q=echo");
    expect(runtimeSearch.status).toBe(200);
    expect(runtimeSearch.headers.get("cache-control")).toBe("no-store");
    const runtimeSearchBody = (await runtimeSearch.json()) as {
      success: boolean;
      data: Array<{
        id: string;
        service: string;
        name: string;
        description: string;
        operationType: ActionDefinition["operationType"];
        authenticated: boolean;
        inputSchema: Record<string, unknown>;
        outputSchema: Record<string, unknown>;
      }>;
    };
    expect(runtimeSearchBody.success).toBe(true);
    expect(runtimeSearchBody.data[0]).toMatchObject({
      id: "example.echo",
      service: "example",
      name: "echo",
      description: "Echo input.",
      operationType: "write",
      authenticated: true,
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    });

    const action = await app.request("/v1/actions/example.echo");
    expect(action.status).toBe(200);
    expect(action.headers.get("cache-control")).toBe("no-store");
    expect(action.headers.get("cloudflare-cdn-cache-control")).toBeNull();
    await expect(action.json()).resolves.toMatchObject({
      success: true,
      meta: {},
      data: {
        id: "example.echo",
        service: "example",
        operationType: "write",
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        followUpActions: [{ actionId: "example.follow_up" }],
        asyncLifecycle: null,
      },
    });

    const run = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { message: "hello" } }),
    });
    expect(run.status).toBe(200);
    expect(run.headers.get("cache-control")).toBe("no-store");
    expect(run.headers.get("cloudflare-cdn-cache-control")).toBeNull();
    await expect(run.json()).resolves.toMatchObject({
      success: true,
      message: "OK",
      data: { message: "hello" },
      meta: {
        actionId: "example.echo",
      },
    });
  });

  it.each(["/api", "/v1"])("enforces search limit boundaries on %s", async (prefix) => {
    const app = createTestServer([{ ...apiKeyProvider, actions: [echoAction] }]).createApp();

    const accepted = await app.request(`${prefix}/actions/search?q=echo&limit=50`);
    expect(accepted.status).toBe(200);

    const rejected = await app.request(`${prefix}/actions/search?q=echo&limit=51`);
    expect(rejected.status).toBe(400);
    const message = "limit must be an integer between 1 and 50.";
    await expect(rejected.json()).resolves.toMatchObject(
      prefix === "/api"
        ? { error: { code: "invalid_input", message } }
        : { success: false, errorCode: "invalid_input", message },
    );
  });

  it("drops stale action search index hits that are missing from the catalog", async () => {
    const staleAction: ActionDefinition = {
      ...echoAction,
      id: "missing.ghost",
      service: "missing",
      name: "ghost",
      description: "Echo ghost input.",
    };
    const actionSearch: ActionSearchIndexProvider = {
      get: async () => buildActionSearchIndex([echoAction, staleAction]),
    };
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { actionSearch },
    ).createApp();

    const apiSearch = await app.request("/api/actions/search?q=echo");
    expect(apiSearch.status).toBe(200);
    const apiResults = (await apiSearch.json()) as Array<{ id: string; inputSchema: Record<string, unknown> }>;
    expect(apiResults.map((result) => result.id)).toEqual(["example.echo"]);
    expect(apiResults[0]).toMatchObject({ authenticated: false });
    expect(apiResults[0]?.inputSchema).toEqual({ type: "object" });

    const runtimeSearch = await app.request("/v1/actions/search?q=echo");
    expect(runtimeSearch.status).toBe(200);
    const runtimeBody = (await runtimeSearch.json()) as {
      success: boolean;
      data: Array<{ id: string; authenticated: boolean; outputSchema: Record<string, unknown> }>;
    };
    expect(runtimeBody.success).toBe(true);
    expect(runtimeBody.data.map((result) => result.id)).toEqual(["example.echo"]);
    expect(runtimeBody.data[0]).toMatchObject({ authenticated: false });
    expect(runtimeBody.data[0]?.outputSchema).toEqual({ type: "object" });
  });

  it("serves v1 apps and authenticated service views without leaking credentials", async () => {
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        providerLoader: new EchoProviderLoader(),
      },
    ).createApp();

    const connectedResponse = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const connected = (await connectedResponse.json()) as { id: string };

    const apps = await app.request("/v1/apps");
    expect(apps.status).toBe(200);
    const appsBody = await apps.json();
    expect(appsBody).toMatchObject({
      success: true,
      meta: {},
      data: [
        {
          id: connected.id,
          service: "example",
          alias: "default",
          authType: "api_key",
          status: "active",
          isDefault: true,
        },
      ],
    });
    expect(JSON.stringify(appsBody)).not.toContain("example-key");

    const authenticated = await app.request("/v1/apps/authenticated?service=example&service=missing");
    expect(authenticated.status).toBe(200);
    await expect(authenticated.json()).resolves.toMatchObject({
      success: true,
      data: ["example"],
    });
  });

  it("replays completed idempotent action requests while preserving no-key behavior", async () => {
    let executions = 0;
    const runs = new MemoryRunLogStore();
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      executions += 1;
      await context.getCredential("example");
      return { ok: true, output: input };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader, runs },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    for (let index = 0; index < 2; index += 1) {
      const response = await app.request("/v1/actions/example.echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: { message: "without-key" } }),
      });
      expect(response.status).toBe(200);
    }

    const first = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-1",
        "x-oo-connector-alias": "default",
      },
      body: JSON.stringify({
        input: { message: "hello", nested: { first: 1, second: 2 } },
      }),
    });
    const firstBody = await first.json();
    const replay = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-1",
      },
      body: JSON.stringify({
        input: { nested: { second: 2, first: 1 }, message: "hello" },
      }),
    });

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("cache-control")).toBe("no-store");
    await expect(replay.json()).resolves.toEqual(firstBody);
    expect(executions).toBe(3);
    expect((await runs.list()).items).toHaveLength(3);
  });

  it("rejects idempotency keys reused for another input, connection, or action", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      executions += 1;
      await context.getCredential("example");
      return { ok: true, output: input };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction, followUpAction],
        },
      ],
      { providerLoader },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const headers = {
      "content-type": "application/json",
      "idempotency-key": "request-conflict",
    };
    const first = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers,
      body: JSON.stringify({ input: { message: "hello" } }),
    });
    expect(first.status).toBe(200);

    const conflicts = await Promise.all([
      app.request("/v1/actions/example.echo", {
        method: "POST",
        headers,
        body: JSON.stringify({ input: { message: "different" } }),
      }),
      app.request("/v1/actions/example.echo", {
        method: "POST",
        headers: { ...headers, "x-oo-connector-alias": "work" },
        body: JSON.stringify({ input: { message: "hello" } }),
      }),
      app.request("/v1/actions/example.follow_up", {
        method: "POST",
        headers,
        body: JSON.stringify({ input: { message: "hello" } }),
      }),
    ]);

    for (const conflict of conflicts) {
      expect(conflict.status).toBe(409);
      await expect(conflict.json()).resolves.toMatchObject({
        success: false,
        errorCode: "idempotency_key_conflict",
      });
    }
    expect(executions).toBe(1);
  });

  it("does not dispatch concurrent requests with the same idempotency key twice", async () => {
    let executions = 0;
    let notifyStarted: (() => void) | undefined;
    let releaseExecutor: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseExecutor = resolve;
    });
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      executions += 1;
      await context.getCredential("example");
      notifyStarted?.();
      await gate;
      return { ok: true, output: input };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const request = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-concurrent",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    };
    const first = app.request("/v1/actions/example.echo", request);
    await started;

    const duplicate = await app.request("/v1/actions/example.echo", request);
    expect(duplicate.status).toBe(409);
    await expect(duplicate.json()).resolves.toMatchObject({
      success: false,
      errorCode: "idempotency_request_in_progress",
    });

    releaseExecutor?.();
    expect((await first).status).toBe(200);
    expect(executions).toBe(1);
  });

  it("replays terminal action failures for an idempotency key", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (_input, context) => {
      executions += 1;
      await context.getCredential("example");
      return {
        ok: false,
        error: { code: "provider_error", message: "Provider rejected the request." },
      };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const request = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-failure",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    };
    const first = await app.request("/v1/actions/example.echo", request);
    const firstBody = await first.json();
    const replay = await app.request("/v1/actions/example.echo", request);

    expect(first.status).toBe(500);
    expect(replay.status).toBe(500);
    await expect(replay.json()).resolves.toEqual(firstBody);
    expect(executions).toBe(1);
  });

  it("replays audited internal failures instead of retrying them", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (_input, context) => {
      executions += 1;
      await context.getCredential("example");
      throw new Error("uncertain provider outcome");
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const request = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-uncertain",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    };
    const first = await app.request("/v1/actions/example.echo", request);
    expect(first.status).toBe(500);
    await expect(first.json()).resolves.toMatchObject({
      success: false,
      errorCode: "internal_error",
      message: "Action execution failed unexpectedly.",
      meta: { auditPersisted: true },
    });

    const duplicate = await app.request("/v1/actions/example.echo", request);
    expect(duplicate.status).toBe(500);
    await expect(duplicate.json()).resolves.toMatchObject({
      success: false,
      errorCode: "internal_error",
      message: "Action execution failed unexpectedly.",
      meta: { auditPersisted: true },
    });
    expect(executions).toBe(1);
  });

  it("does not retry an action when persisting its completed response fails", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (input, context) => {
      executions += 1;
      await context.getCredential("example");
      return { ok: true, output: input };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        providerLoader,
        idempotency: new FailingCompleteIdempotencyStore(),
      },
    ).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const request = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-persistence-failure",
      },
      body: JSON.stringify({ input: { message: "hello" } }),
    };

    const failed = await app.request("/v1/actions/example.echo", request);
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toEqual({
      success: false,
      message: "Internal server error.",
      data: null,
      errorCode: "internal_error",
      meta: {},
    });
    const duplicate = await app.request("/v1/actions/example.echo", request);
    expect(duplicate.status).toBe(409);
    await expect(duplicate.json()).resolves.toMatchObject({
      success: false,
      errorCode: "idempotency_request_in_progress",
    });
    expect(executions).toBe(1);
  });

  it("rejects invalid idempotency keys before dispatching an action", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (input) => {
      executions += 1;
      return { ok: true, output: input };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader },
    ).createApp();

    const response = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "x".repeat(256),
      },
      body: JSON.stringify({ input: {} }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "invalid_input",
    });
    expect(executions).toBe(0);
  });

  it("rejects deeply nested idempotent inputs before claiming the key", async () => {
    let executions = 0;
    const providerLoader = new ActionProviderLoader(async (input) => {
      executions += 1;
      return { ok: true, output: input };
    });
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      { providerLoader },
    ).createApp();
    let input: unknown = "leaf";
    for (let depth = 0; depth <= actionInputMaxDepth; depth += 1) {
      input = { child: input };
    }
    const headers = {
      "content-type": "application/json",
      "idempotency-key": "request-too-deep",
    };

    const rejected = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers,
      body: JSON.stringify({ input }),
    });
    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toMatchObject({
      success: false,
      errorCode: "invalid_input",
      message: `Action input must not exceed an object/array nesting depth of ${actionInputMaxDepth} levels when Idempotency-Key is provided.`,
    });
    expect(executions).toBe(0);

    const accepted = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers,
      body: JSON.stringify({ input: { child: "leaf" } }),
    });
    expect(accepted.status).toBe(200);
    expect(executions).toBe(1);
  });

  it("maps v1 runtime failures to stable envelopes", async () => {
    const app = createTestServer(
      [
        {
          ...apiKeyProvider,
          actions: [echoAction],
        },
      ],
      {
        providerLoader: new EchoProviderLoader(),
      },
    ).createApp();

    const unknown = await app.request("/v1/actions/example.missing");
    expect(unknown.status).toBe(404);
    await expect(unknown.json()).resolves.toMatchObject({
      success: false,
      errorCode: "unknown_action",
      meta: { actionId: "example.missing" },
    });

    const missingConnection = await app.request("/v1/actions/example.echo", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-oo-connector-alias": "work",
      },
      body: JSON.stringify({ input: {} }),
    });
    expect(missingConnection.status).toBe(404);
    await expect(missingConnection.json()).resolves.toMatchObject({
      success: false,
      errorCode: "connection_not_found",
    });

    const proxy = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "/anything", method: "GET" }),
    });
    expect(proxy.status).toBe(501);
    await expect(proxy.json()).resolves.toMatchObject({
      success: false,
      errorCode: "proxy_not_supported",
    });
  });

  it("executes provider proxy requests through the v1 runtime envelope", async () => {
    const app = createTestServer([apiKeyProvider], {
      providerLoader: new ProxyProviderLoader(),
    }).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" }, connectionName: "work" }),
    });

    const response = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-oo-connector-alias": "work",
      },
      body: JSON.stringify({
        endpoint: "/items",
        method: "post",
        query: { limit: 2 },
        headers: { accept: "application/json" },
        body: { name: "Example" },
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: "OK",
      data: {
        status: 202,
        headers: { "content-type": "application/json" },
        data: {
          endpoint: "/items",
          method: "POST",
          query: { limit: 2 },
          headers: { accept: "application/json" },
          body: { name: "Example" },
          authType: "api_key",
        },
      },
      meta: {},
    });
  });

  it("returns provider error headers in the v1 failure envelope except on an unfollowed redirect", async () => {
    const headers = { "content-type": "application/json", "retry-after": "30", "x-ratelimit-remaining": "0" };
    const responses = [
      new Response(JSON.stringify({ error: "slow down" }), { status: 429, headers }),
      new Response("moved", { status: 302, headers: { "x-signed-target": "signature" } }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => responses.shift() ?? new Response("unexpected extra request", { status: 500 })),
    );
    const proxy = defineProviderProxy({
      service: "example",
      baseUrl: "https://api.example.com/",
      auth: { type: "bearer" },
    });
    const app = createTestServer([apiKeyProvider], { providerLoader: new ProxyProviderLoader(proxy) }).createApp();
    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" }, connectionName: "work" }),
    });
    const request = {
      method: "POST",
      headers: { "content-type": "application/json", "x-oo-connector-alias": "work" },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    };

    const rateLimited = await app.request("/v1/proxy/example", request);
    const redirected = await app.request("/v1/proxy/example", request);

    expect(rateLimited.status).toBe(429);
    await expect(rateLimited.json()).resolves.toEqual({
      success: false,
      errorCode: "rate_limited",
      message: JSON.stringify({ error: "slow down" }),
      data: { status: 429, headers },
      meta: { service: "example" },
    });
    await expect(redirected.json()).resolves.toEqual({
      success: false,
      errorCode: "provider_error",
      message: "provider request failed with HTTP 302",
      data: { status: 302 },
      meta: { service: "example" },
    });
  });

  it("propagates HTTP request cancellation to provider proxy execution", async () => {
    const controller = new AbortController();
    let proxyStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      proxyStarted = resolve;
    });
    let proxySignal: AbortSignal | undefined;
    const app = createTestServer([apiKeyProvider], {
      providerLoader: new ProxyProviderLoader(async (_input, context) => {
        proxySignal = context.signal;
        proxyStarted?.();
        await new Promise<void>((_resolve, reject) => {
          if (!context.signal) {
            reject(new Error("proxy request signal missing"));
            return;
          }
          context.signal.addEventListener("abort", () => reject(new Error("proxy request aborted")), { once: true });
        });
        return { ok: true, response: { status: 200, headers: {}, data: {} } };
      }),
    }).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    const responsePromise = app.fetch(
      new Request("http://localhost/v1/proxy/example", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: "/items", method: "GET" }),
        signal: controller.signal,
      }),
    );
    await started;
    controller.abort();
    const response = await responsePromise;

    expect(proxySignal?.aborted).toBe(true);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "execution_cancelled",
    });
  });

  it("reports a provider proxy timeout as HTTP 500 with data.status 504", async () => {
    const app = createTestServer([apiKeyProvider], {
      providerLoader: new ProxyProviderLoader(async () => ({
        // The failure defineProviderProxy returns once its per-request deadline fires.
        ok: false,
        error: {
          code: "provider_error",
          message: "example request timed out",
          details: { status: 504, details: undefined },
        },
      })),
    }).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });

    const response = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      success: false,
      message: "example request timed out",
      data: { status: 504 },
      errorCode: "provider_error",
      meta: { service: "example" },
    });
  });

  it("applies stored runtime token proxy grants independently of action rules", async () => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    const app = createTestServer([apiKeyProvider], {
      runtimeTokens,
      auth: { adminToken: "local-token" },
      providerLoader: new ProxyProviderLoader(),
    }).createApp();

    await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "example-key" } }),
    });
    const deniedCreation = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Actions only",
        allowedActions: ["*"],
        blockedActions: [],
        allowedProxies: [],
      }),
    });
    const deniedToken = (await deniedCreation.json()) as { token: string };
    const grantedCreation = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "authorization": "Bearer local-token", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Example proxy",
        allowedActions: ["example.echo"],
        blockedActions: ["example.delete"],
        allowedProxies: ["example"],
      }),
    });
    const grantedToken = (await grantedCreation.json()) as { token: string };
    const request = (token: string) => ({
      method: "POST",
      headers: { "authorization": `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    });

    const denied = await app.request("/v1/proxy/example", request(deniedToken.token));
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({ errorCode: "proxy_not_allowed" });

    const granted = await app.request("/v1/proxy/example", request(grantedToken.token));
    expect(granted.status).toBe(200);
  });

  it("rejects invalid provider proxy endpoints", async () => {
    const app = createTestServer([apiKeyProvider], {
      providerLoader: new ProxyProviderLoader(),
    }).createApp();

    const response = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "https://evil.test/a", method: "GET" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "invalid_input",
    });
  });

  it("maps provider proxy failures to stable v1 envelopes", async () => {
    const app = createTestServer([apiKeyProvider], {
      providerLoader: new ProxyProviderLoader(async () => ({
        ok: false,
        error: {
          code: "authorization_failed",
          message: "Provider rejected the credential.",
          details: { status: 401 },
        },
      })),
    }).createApp();

    const response = await app.request("/v1/proxy/example", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: "/items", method: "GET" }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      errorCode: "authorization_failed",
      message: "Provider rejected the credential.",
      data: { status: 401 },
    });
  });

  it("uploads, serves, and deletes local transit files", async () => {
    const rootDir = await createTempDir();
    try {
      const { entries, logger } = createTestLogger();
      const app = createTestServer([apiKeyProvider], {
        transitFiles: createTestTransitFiles(rootDir),
        logger,
      }).createApp();
      const form = new FormData();
      form.set("file", new File(["hello transit"], "report.TXT", { type: "text/plain" }));

      const upload = await app.request("/api/files", {
        method: "POST",
        body: form,
      });
      expect(upload.status).toBe(200);
      const uploadBody = (await upload.json()) as {
        fileId: string;
        downloadUrl: string;
        sizeBytes: number;
        name: string;
        mimeType: string;
      };
      expect(uploadBody.fileId).toMatch(/^[a-f0-9]{32}\.txt$/);
      expect(uploadBody.downloadUrl).toBe(`http://localhost:3000/api/files/${uploadBody.fileId}`);
      expect(uploadBody.sizeBytes).toBe(13);
      expect(uploadBody.name).toBe("report.TXT");
      expect(uploadBody.mimeType).toBe("text/plain");

      const download = await app.request(`/api/files/${uploadBody.fileId}`);
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toBe("text/plain");
      expect(download.headers.get("content-length")).toBe("13");
      expect(download.headers.get("content-disposition")).toBe('attachment; filename="report.TXT"');
      await expect(download.text()).resolves.toBe("hello transit");

      const deleted = await app.request(`/api/files/${uploadBody.fileId}`, {
        method: "DELETE",
      });
      expect(deleted.status).toBe(200);
      await expect(deleted.json()).resolves.toEqual({ fileId: uploadBody.fileId, deleted: true });

      const missing = await app.request(`/api/files/${uploadBody.fileId}`);
      expect(missing.status).toBe(404);
      expect(
        entries.filter((entry) => entry.message === "runtime request completed").map((entry) => entry.fields.path),
      ).toEqual(["/api/files", "/api/files/:fileId", "/api/files/:fileId", "/api/files/:fileId"]);
      expect(JSON.stringify(entries)).not.toContain(uploadBody.fileId);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("redacts transit file capabilities from failed request logs", async () => {
    const { entries, logger } = createTestLogger();
    const transitFiles = createTestTransitFiles(".tmp/test-transit-files");
    vi.spyOn(transitFiles, "response").mockRejectedValue(new Error("Download failed."));
    const app = createTestServer([apiKeyProvider], { transitFiles, logger }).createApp();
    const fileId = `${"a".repeat(32)}.txt`;

    const response = await app.request(`/api/files/${fileId}?token=private-query`);

    expect(response.status).toBe(500);
    expect(entries.find((entry) => entry.message === "request failed")?.fields.path).toBe("/api/files/:fileId");
    expect(entries.find((entry) => entry.message === "runtime request completed")?.fields).toMatchObject({
      path: "/api/files/:fileId",
      status: 500,
    });
    expect(JSON.stringify(entries)).not.toContain(fileId);
    expect(JSON.stringify(entries)).not.toContain("private-query");
  });

  it("uses the injected Node transit upload handler", async () => {
    const uploadTransitFile = vi.fn(async (): Promise<TransitFileUpload> => ({
      fileId: `${"a".repeat(32)}.txt`,
      downloadUrl: `http://localhost:3000/api/files/${"a".repeat(32)}.txt`,
      sizeBytes: 6,
      name: "streamed.txt",
      mimeType: "text/plain",
    }));
    const app = createTestServer([apiKeyProvider], { uploadTransitFile }).createApp();

    const response = await app.request("/api/files", { method: "POST", body: "stream" });

    expect(response.status).toBe(200);
    expect(uploadTransitFile).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toMatchObject({ name: "streamed.txt", sizeBytes: 6 });
  });

  it("keeps transit file downloads public when admin auth is enabled", async () => {
    const rootDir = await createTempDir();
    try {
      const app = createTestServer([apiKeyProvider], {
        auth: { adminToken: "local-token" },
        transitFiles: createTestTransitFiles(rootDir),
      }).createApp();
      const form = new FormData();
      form.set("file", new File(["download me"], "note.txt"));

      const unauthorizedUpload = await app.request("/api/files", {
        method: "POST",
        body: form,
      });
      expect(unauthorizedUpload.status).toBe(401);

      const authorizedForm = new FormData();
      authorizedForm.set("file", new File(["download me"], "note.txt"));
      const upload = await app.request("/api/files", {
        method: "POST",
        headers: { authorization: "Bearer local-token" },
        body: authorizedForm,
      });
      expect(upload.status).toBe(200);
      const uploadBody = (await upload.json()) as { fileId: string };

      const download = await app.request(`/api/files/${uploadBody.fileId}`);
      expect(download.status).toBe(200);
      await expect(download.text()).resolves.toBe("download me");
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects transit files over the configured local limit", async () => {
    const rootDir = await createTempDir();
    try {
      const app = createTestServer([apiKeyProvider], {
        transitFiles: createTestTransitFiles(rootDir, { maxBytes: 4 }),
      }).createApp();
      const form = new FormData();
      form.set("file", new File(["12345"], "large.bin"));

      const response = await app.request("/api/files", {
        method: "POST",
        body: form,
      });

      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toMatchObject({
        error: {
          code: "file_too_large",
        },
      });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("validates the run stats window before querying the store", async () => {
    const runs = new MemoryRunLogStore();
    runs.stats.mockImplementation(async ({ days }) => ({
      dates: days.map((day) => day.date),
      buckets: [],
      retentionLimit: 5000,
    }));
    const app = createTestServer([apiKeyProvider], { runs }).createApp();
    for (const query of [
      "days=",
      "days=0",
      "days=-1",
      "days=1.5",
      "days=366",
      "timeZone=Not/AZone",
      "scope=",
      "scope=..",
    ]) {
      expect((await app.request(`/api/runs/stats?${query}`)).status).toBe(400);
    }
    expect(runs.stats).not.toHaveBeenCalled();
    const response = await app.request("/api/runs/stats");
    expect(response.status).toBe(200);
    expect((await response.json()).dates).toHaveLength(30);
    expect(runs.stats.mock.calls[0]?.[0].days[0]?.start).toMatch(/T00:00:00.000Z$/);
    await app.request("/api/runs/stats?days=1&timeZone=Asia%2FKathmandu&scope=tenant-a");
    expect(runs.stats).toHaveBeenLastCalledWith({
      days: [
        {
          date: expect.any(String),
          start: expect.stringMatching(/T18:15:00.000Z$/),
          end: expect.stringMatching(/T18:15:00.000Z$/),
        },
      ],
      scope: "tenant-a",
    });
  });

  it("paginates run logs through the web console API", async () => {
    const runs = new MemoryRunLogStore();
    await runs.add(createRunLog("run-1", "2026-06-30T00:00:00.000Z"));
    await runs.add(createRunLog("run-2", "2026-06-30T00:00:01.000Z"));
    await runs.add(createRunLog("run-3", "2026-06-30T00:00:02.000Z"));
    const app = createTestServer([apiKeyProvider], { runs }).createApp();

    const first = await app.request("/api/runs?limit=2");
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as RunLogPage;
    expect(firstBody.items.map((run) => run.id)).toEqual(["run-3", "run-2"]);
    expect(firstBody.nextCursor).toBeTruthy();

    const query = new URLSearchParams({ limit: "2", cursor: firstBody.nextCursor! });
    const second = await app.request(`/api/runs?${query}`);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as RunLogPage;
    expect(secondBody.items.map((run) => run.id)).toEqual(["run-1"]);
    expect(secondBody.nextCursor).toBeUndefined();

    const invalid = await app.request("/api/runs?limit=500");
    expect(invalid.status).toBe(400);
  });

  it("filters run logs by service through the web console API", async () => {
    const runs = new MemoryRunLogStore();
    await runs.add({
      ...createRunLog("gmail-1", "2026-06-30T00:00:00.000Z"),
      actionId: "mail.search_threads",
      service: "gmail",
    });
    await runs.add({
      ...createRunLog("hackernews-1", "2026-06-30T00:00:01.000Z"),
      actionId: "news.get_best_stories",
      service: "hackernews",
    });
    await runs.add({
      ...createRunLog("gmail-2", "2026-06-30T00:00:02.000Z"),
      actionId: "mail.list_threads",
      service: "gmail",
    });
    const app = createTestServer([apiKeyProvider], { runs }).createApp();

    const response = await app.request("/api/runs?service=gmail&limit=1");
    expect(response.status).toBe(200);
    const firstBody = (await response.json()) as RunLogPage;
    expect(firstBody.items.map((run) => run.id)).toEqual(["gmail-2"]);
    expect(firstBody.nextCursor).toBeTruthy();

    const query = new URLSearchParams({ service: "gmail", limit: "1", cursor: firstBody.nextCursor! });
    const second = await app.request(`/api/runs?${query}`);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as RunLogPage;
    expect(secondBody.items.map((run) => run.id)).toEqual(["gmail-1"]);
    expect(secondBody.nextCursor).toBeUndefined();
  });

  it("filters run logs by action, caller, and status and returns run details", async () => {
    const runs = new MemoryRunLogStore();
    await runs.add(createRunLog("run-other", "2026-06-30T00:00:00.000Z"));
    await runs.add({
      ...createRunLog("run-match", "2026-06-30T00:00:01.000Z"),
      actionId: "example.failed",
      caller: "mcp",
      ok: false,
    });
    const app = createTestServer([apiKeyProvider], { runs }).createApp();

    const response = await app.request("/api/runs?actionId=example.failed&caller=mcp&ok=false");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ items: [{ id: "run-match" }] });

    const detail = await app.request("/api/runs/run-match");
    expect(detail.status).toBe(200);
    await expect(detail.json()).resolves.toMatchObject({ id: "run-match", actionId: "example.failed" });
    expect((await app.request("/api/runs/missing")).status).toBe(404);

    expect((await app.request("/api/runs?caller=unknown")).status).toBe(400);
    expect((await app.request("/api/runs?ok=maybe")).status).toBe(400);
    expect((await app.request(`/api/runs?actionId=${"a".repeat(257)}`)).status).toBe(400);
  });
});

it.each(["missing", "unreadable"])("handles %s definitions in runtime catalog responses", async (state) => {
  const catalog = createCatalogStore([catalogOnlyProvider]);
  vi.spyOn(catalog, "getAction").mockImplementation(async () => {
    if (state === "unreadable") throw new Error("private catalog file path");
    return undefined;
  });
  const app = createTestServer([catalogOnlyProvider], { catalog }).createApp();
  for (const path of [
    `/v1/actions?service=${catalogOnlyProvider.service}`,
    `/v1/actions/${catalogOnlyProvider.actions[0]!.id}`,
  ]) {
    const response = await app.request(path);
    expect(response.status).toBe(state === "missing" ? 404 : 500);
    const body = await response.json();
    expect(body.errorCode).toBe(state === "missing" ? "unknown_action" : "internal_error");
    expect(JSON.stringify(body)).not.toContain("private catalog file path");
  }
});

interface TestAuthOptions {
  adminToken?: string;
  runtimeToken?: string;
  verifyRuntimeJwt?: RuntimeJwtVerifier;
}

interface CreateTestServerOptions {
  mcpOutputMode?: McpOutputMode;
  catalog?: CatalogStore;
  marketplace?: MarketplaceService;
  auth?: TestAuthOptions;
  publicOrigin?: string;
  actionPolicy?: ActionPolicyService;
  actionSearch?: ActionSearchIndexProvider;
  providerLoader?: IProviderLoader;
  logger?: Logger;
  idempotency?: IIdempotencyStore;
  runtimeTokens?: RuntimeTokenService;
  runtimePolicyStore?: IRuntimePolicyStore;
  runs?: MemoryRunLogStore;
  staticRoot?: string | false;
  transitFiles?: TransitFileService;
  uploadTransitFile?: (request: Request) => Promise<TransitFileUpload>;
  secretCodec?: ISecretCodec;
  allowedCustomOAuth?: string[];
  oauthCloseDelaySeconds?: number;
  oauthResultOrigins?: string[];
  eventVerifyToken?: string;
}

function createTestServer(providers: ProviderDefinition[], options: CreateTestServerOptions = {}): ConnectServer {
  const requestDatabase = new SqliteRuntimeDatabase(":memory:");
  requestDatabases.push(requestDatabase);
  const catalog = new CustomMcpCatalog(
    options.catalog ?? createCatalogStore(providers, { executableActionIds: ["example.echo"] }),
    requestDatabase.customMcpStore,
  );
  const providerLoader: IProviderLoader = new CustomMcpLoader(
    options.providerLoader ?? new EmptyProviderLoader(),
    catalog,
  );
  const idempotency = options.idempotency ?? new MemoryIdempotencyStore();
  const runtimeTokens = options.runtimeTokens ?? new RuntimeTokenService(new MemoryRuntimeTokenStore());
  const runs = options.runs ?? new MemoryRunLogStore();
  const connections = new ConnectionService({
    catalog,
    providerLoader,
    store: new MemoryConnectionStore(),
    onConnected: (summary, credential) => customMcp.connectionSaved(summary, credential),
  });
  const allowedCustomOAuth = new Set(options.allowedCustomOAuth);
  const isCustomClientConfigAllowed = (service: string): boolean =>
    allowedCustomOAuth.has("*") || allowedCustomOAuth.has(service);
  const clientConfigs = new OAuthClientConfigService({
    catalog,
    origin: "http://localhost:3000",
    store: new MemoryOAuthClientConfigStore(),
    isCustomClientConfigAvailable: (service) =>
      (options.secretCodec?.encrypted ?? false) && isCustomClientConfigAllowed(service),
  });
  const customMcp = new CustomMcpService({
    catalog,
    store: requestDatabase.customMcpStore,
    oauthClientConfigs: clientConfigs,
  });
  const transitFiles =
    options.transitFiles ??
    new TransitFileService({
      rootDir: ".tmp/test-transit-files",
      publicOrigin: "http://localhost:3000",
      ttlSeconds: 60,
      maxBytes: 1024 * 1024,
    });

  const actionRunner = new ActionRunner({
    catalog,
    providerLoader,
    connections,
    runs,
    transitFiles,
    logger: options.logger,
  });
  const staticRoot = typeof options.staticRoot === "string" ? options.staticRoot : undefined;

  return new ConnectServer({
    customMcp,
    mcpOutputMode: options.mcpOutputMode,
    marketplace: options.marketplace,
    catalog,
    publicOrigin: options.publicOrigin ?? "http://localhost:3000",
    providerLoader,
    connections,
    oauthClientConfigs: clientConfigs,
    oauthFlow: new OAuthFlowService({
      clientConfigs,
      connections,
      providerLoader,
      states: new MemoryOAuthStateStore(),
      requests: requestDatabase.connectionRequestStore,
      secretCodec: options.secretCodec,
      isCustomClientConfigAllowed,
    }),
    actions: actionRunner,
    idempotency,
    transitFiles,
    uploadTransitFile: options.uploadTransitFile,
    runtimeTokens,
    oauthClients: requestDatabase.oauthClientStore,
    oauthCodes: requestDatabase.oauthCodeStore,
    oauthTokens: requestDatabase.oauthTokenStore,
    oauthKeys: requestDatabase.oauthSigningKeyStore,
    runtimeTokenStore: requestDatabase.runtimeTokenStore,
    runtimePolicyStore: options.runtimePolicyStore ?? new MemoryRuntimePolicyStore(),
    registerStaticRoutes: staticRoot ? (app) => registerStaticRoutes(app, { root: staticRoot }) : undefined,
    auth: {
      ...options.auth,
      hasRuntimeTokens: async () => (await runtimeTokens.listTokens()).length > 0,
      resolveRuntimeToken: (token) => runtimeTokens.resolveToken(token),
      verifyRuntimeJwt: options.auth?.verifyRuntimeJwt,
    },
    actionPolicy: options.actionPolicy,
    actionSearch: options.actionSearch,
    logger: options.logger,
    oauthCloseDelaySeconds: options.oauthCloseDelaySeconds,
    oauthResultOrigins: options.oauthResultOrigins,
    eventVerifyToken: options.eventVerifyToken,
  });
}

type TestLogEntry = {
  level: "error" | "info" | "warn";
  fields: Record<string, unknown>;
  message: string;
};

function createTestLogger(): { entries: TestLogEntry[]; logger: Logger } {
  const entries: TestLogEntry[] = [];
  const record =
    (level: TestLogEntry["level"]) =>
    (fields: Record<string, unknown>, message: string): void => {
      entries.push({ level, fields, message });
    };

  return {
    entries,
    logger: {
      error: vi.fn(record("error")),
      info: vi.fn(record("info")),
      warn: vi.fn(record("warn")),
    } as unknown as Logger,
  };
}

async function createTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "oomol-connect-files-"));
}

async function createTestStaticRoot(): Promise<string> {
  const root = await createTempDir();
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "index.html"), '<!doctype html><div id="root"></div>');
  await writeFile(join(root, "assets", "console.js"), "console.log('ok');");
  return root;
}

function createTestTransitFiles(rootDir: string, options: { maxBytes?: number } = {}): TransitFileService {
  return new TransitFileService({
    rootDir,
    publicOrigin: "http://localhost:3000",
    ttlSeconds: 60,
    maxBytes: options.maxBytes ?? 1024 * 1024,
  });
}

class EmptyProviderLoader implements IProviderLoader {
  async loadActionExecutor(): Promise<never> {
    throw new Error("No actions are available in this test.");
  }

  async loadProxyExecutor(): Promise<ProviderProxyExecutor | undefined> {
    return undefined;
  }

  async loadCredentialValidators(): Promise<undefined> {
    return undefined;
  }
}

class HangingCredentialValidatorLoader implements IProviderLoader {
  private readonly onStarted: (signal: AbortSignal | undefined) => void;

  constructor(onStarted: (signal: AbortSignal | undefined) => void) {
    this.onStarted = onStarted;
  }

  async loadActionExecutor(): Promise<never> {
    throw new Error("No actions are available in this test.");
  }

  async loadProxyExecutor(): Promise<ProviderProxyExecutor | undefined> {
    return undefined;
  }

  async loadCredentialValidators(): Promise<{
    apiKey(
      _input: { apiKey: string; values: Record<string, string> },
      options: { signal?: AbortSignal },
    ): Promise<void>;
  }> {
    return {
      apiKey: async (_input, options) => {
        this.onStarted(options.signal);
        await new Promise<void>((_resolve, reject) => {
          if (!options.signal) {
            reject(new Error("request signal missing"));
            return;
          }
          options.signal.addEventListener("abort", () => reject(new Error("request aborted")), { once: true });
        });
      },
    };
  }
}

class EchoProviderLoader implements IProviderLoader {
  async loadActionExecutor(): Promise<ActionExecutor> {
    return async (input, context) => {
      await context.getCredential("example");
      return { ok: true, output: input };
    };
  }

  async loadProxyExecutor(): Promise<ProviderProxyExecutor | undefined> {
    return undefined;
  }

  async loadCredentialValidators(): Promise<{
    apiKey(): Promise<{
      profile: {
        accountId: string;
        displayName: string;
        grantedScopes: string[];
      };
    }>;
  }> {
    return {
      async apiKey() {
        return {
          profile: {
            accountId: "example-account",
            displayName: "Example Account",
            grantedScopes: [],
          },
        };
      },
    };
  }
}

class ActionProviderLoader extends EchoProviderLoader {
  private readonly executor: ActionExecutor;

  constructor(executor: ActionExecutor) {
    super();
    this.executor = executor;
  }

  override async loadActionExecutor(): Promise<ActionExecutor> {
    return this.executor;
  }
}

class ProxyProviderLoader extends EchoProviderLoader {
  private readonly proxy?: ProviderProxyExecutor;

  constructor(proxy?: ProviderProxyExecutor) {
    super();
    this.proxy = proxy;
  }

  override async loadProxyExecutor(): Promise<ProviderProxyExecutor> {
    return (
      this.proxy ??
      (async (input, context) => {
        const credential = await context.getCredential("example");
        return {
          ok: true,
          response: {
            status: 202,
            headers: { "content-type": "application/json" },
            data: {
              endpoint: input.endpoint,
              method: input.method,
              query: input.query,
              headers: input.headers,
              body: input.body,
              authType: credential?.authType,
            },
          },
        };
      })
    );
  }
}

class TransitEchoProviderLoader extends EchoProviderLoader {
  override async loadActionExecutor(): Promise<ActionExecutor> {
    return async (_input, context) => {
      await context.getCredential("example");
      const upload = await context.transitFiles?.create(new File(["from executor"], "executor.txt"));
      return { ok: true, output: upload };
    };
  }
}

class MemoryConnectionStore implements IConnectionStore {
  private readonly store = new Map<string, StoredConnection>();

  async getById(id: string): Promise<StoredConnection | undefined> {
    return [...this.store.values()].find((connection) => connection.id === id);
  }

  async get(service: string, connectionName: string): Promise<StoredConnection | undefined> {
    return this.store.get(createConnectionKey(service, connectionName));
  }

  private readonly retirementGenerations = new Map<string, string>();

  async getRetirementGeneration(service: string, connectionName: string): Promise<string> {
    const key = JSON.stringify([service, connectionName]);
    let generation = this.retirementGenerations.get(key);
    if (!generation) {
      generation = crypto.randomUUID();
      this.retirementGenerations.set(key, generation);
    }
    return generation;
  }

  async setIfCurrentGeneration(
    service: string,
    connectionName: string,
    credential: ResolvedCredential,
    retirementGeneration: string,
  ) {
    if ((await this.getRetirementGeneration(service, connectionName)) !== retirementGeneration) return undefined;
    return this.set(service, connectionName, credential);
  }

  async set(service: string, connectionName: string, credential: ResolvedCredential) {
    const key = createConnectionKey(service, connectionName);
    const connection = {
      id: this.store.get(key)?.id ?? crypto.randomUUID(),
      revision: crypto.randomUUID(),
      service,
      connectionName,
      credential,
    };
    this.store.set(key, connection);
    return connection;
  }

  async updateCredential(input: StoredConnection): Promise<boolean> {
    const key = createConnectionKey(input.service, input.connectionName);
    const current = this.store.get(key);
    if (current?.id !== input.id || current.revision !== input.revision) return false;
    this.store.set(key, { ...input, revision: crypto.randomUUID() });
    return true;
  }

  async delete(service: string, connectionName: string): Promise<void> {
    this.retirementGenerations.set(JSON.stringify([service, connectionName]), crypto.randomUUID());
    this.store.delete(createConnectionKey(service, connectionName));
  }

  async list(): Promise<StoredConnection[]> {
    return [...this.store.values()];
  }
}

function createConnectionKey(service: string, connectionName: string): string {
  return `${service}:${connectionName}`;
}

class MemoryOAuthClientConfigStore implements IOAuthClientConfigStore {
  private readonly configs = new Map<string, OAuthClientConfig>();

  async get(service: string): Promise<OAuthClientConfig | undefined> {
    return this.configs.get(service);
  }

  async set(config: OAuthClientConfig): Promise<void> {
    this.configs.set(config.service, config);
  }

  async delete(service: string): Promise<void> {
    this.configs.delete(service);
  }

  async list(): Promise<OAuthClientConfig[]> {
    return [...this.configs.values()];
  }
}

class MemoryOAuthStateStore implements IOAuthStateStore {
  private readonly states = new Map<string, OAuthAuthorizationState>();

  async deleteCreatedBefore(cutoff: string): Promise<void> {
    for (const [state, value] of this.states) {
      if (value.createdAt < cutoff) this.states.delete(state);
    }
  }

  async set(state: OAuthAuthorizationState): Promise<void> {
    this.states.set(state.state, state);
  }

  async take(state: string): Promise<OAuthAuthorizationState | undefined> {
    const value = this.states.get(state);
    this.states.delete(state);
    return value;
  }
}

class MemoryRuntimeTokenStore implements IRuntimeTokenStore {
  private readonly tokens = new Map<string, RuntimeTokenRecord>();

  async hasAny(): Promise<boolean> {
    return this.tokens.size > 0;
  }

  async add(record: RuntimeTokenRecord): Promise<void> {
    this.tokens.set(record.id, record);
  }

  async list(): Promise<RuntimeTokenRecord[]> {
    return [...this.tokens.values()].sort((left, right) =>
      right.createdAt === left.createdAt
        ? right.id.localeCompare(left.id)
        : right.createdAt.localeCompare(left.createdAt),
    );
  }

  async findByHash(tokenHash: string): Promise<RuntimeTokenRecord | undefined> {
    return [...this.tokens.values()].find((token) => token.tokenHash === tokenHash);
  }

  async findById(id: string): Promise<RuntimeTokenRecord | undefined> {
    return this.tokens.get(id);
  }

  async updatePolicy(id: string, policy: TokenPolicy): Promise<RuntimeTokenRecord | undefined> {
    const token = this.tokens.get(id);
    if (!token) {
      return undefined;
    }
    const updated = { ...token, ...policy, allowedConnections: policy.allowedConnections ?? [] };
    this.tokens.set(id, updated);
    return updated;
  }

  async revoke(id: string): Promise<boolean> {
    return this.tokens.delete(id);
  }

  async markUsed(id: string, usedAt: string): Promise<void> {
    const token = this.tokens.get(id);
    if (token) {
      this.tokens.set(id, { ...token, lastUsedAt: usedAt });
    }
  }
}

class MemoryRuntimePolicyStore implements IRuntimePolicyStore {
  record?: RuntimePolicyRecord;
  reads = 0;
  writes = 0;

  async get(): Promise<RuntimePolicyRecord | undefined> {
    this.reads += 1;
    return this.record;
  }

  async set(record: RuntimePolicyRecord): Promise<void> {
    this.writes += 1;
    this.record = record;
  }
}

type MemoryIdempotencyRecord =
  | {
      claimId: string;
      requestHash: string;
      state: "in_progress";
      expiresAt: string;
    }
  | {
      claimId: string;
      requestHash: string;
      state: "completed";
      response: RuntimeActionHttpResult;
      expiresAt: string;
    };

class MemoryIdempotencyStore implements IIdempotencyStore {
  private readonly records = new Map<string, MemoryIdempotencyRecord>();

  async claim(input: IdempotencyClaimInput): Promise<IdempotencyClaimResult> {
    const current = this.records.get(input.keyHash);
    if (current && current.expiresAt <= input.now) {
      this.records.delete(input.keyHash);
    }

    const record = this.records.get(input.keyHash);
    if (!record) {
      this.records.set(input.keyHash, {
        claimId: input.claimId,
        requestHash: input.requestHash,
        state: "in_progress",
        expiresAt: input.expiresAt,
      });
      return { kind: "acquired" };
    }
    if (record.requestHash !== input.requestHash) {
      return { kind: "conflict" };
    }
    if (record.state === "in_progress") {
      return { kind: "in_progress" };
    }
    return { kind: "completed", response: record.response };
  }

  async complete(input: CompleteIdempotencyInput): Promise<boolean> {
    const record = this.records.get(input.keyHash);
    if (
      !record ||
      record.state !== "in_progress" ||
      record.claimId !== input.claimId ||
      record.requestHash !== input.requestHash
    ) {
      return false;
    }

    this.records.set(input.keyHash, {
      ...record,
      state: "completed",
      response: input.response,
      expiresAt: input.expiresAt,
    });
    return true;
  }
}

class FailingCompleteIdempotencyStore extends MemoryIdempotencyStore {
  override async complete(_input: CompleteIdempotencyInput): Promise<boolean> {
    return false;
  }
}

class MemoryRunLogStore implements IRunLogStore {
  readonly stats = vi.fn<IRunLogStore["stats"]>();
  private readonly runs: RunLog[] = [];
  private readonly addError?: Error;

  constructor(addError?: Error) {
    this.addError = addError;
  }

  async add(run: RunLog): Promise<{ retentionApplied: boolean }> {
    if (this.addError) throw this.addError;
    this.runs.unshift(run);
    return { retentionApplied: true };
  }

  async get(id: string): Promise<RunLog | undefined> {
    return this.runs.find((run) => run.id === id);
  }

  async list(input: RunLogListInput = {}): Promise<RunLogPage> {
    const defaultLimit = this.runs.length || 1;
    const limit = Math.max(1, Math.min(input.limit ?? defaultLimit, defaultLimit));
    const cursor = decodeRunLogCursor(input.cursor);
    const filteredRuns = this.runs.filter(
      (run) =>
        (!input.service || run.service === input.service) &&
        (!input.actionId || run.actionId === input.actionId) &&
        (!input.caller || run.caller === input.caller) &&
        (input.ok === undefined || run.ok === input.ok),
    );
    const start = cursor
      ? filteredRuns.findIndex((run) => run.startedAt === cursor.startedAt && run.id === cursor.id) + 1
      : 0;
    const runs = filteredRuns.slice(start < 0 ? 0 : start, start + limit + 1);
    const items = runs.slice(0, limit);

    return {
      items,
      nextCursor: runs.length > limit && items.length > 0 ? encodeRunLogCursor(items[items.length - 1]) : undefined,
    };
  }

  async deleteByScope(): Promise<number> {
    return 0;
  }
}

function createRunLog(id: string, startedAt: string): RunLog {
  return {
    id,
    service: "example",
    actionId: "example.echo",
    caller: "web",
    startedAt,
    completedAt: startedAt,
    durationMs: 0,
    ok: true,
  };
}

it.each(["static", "jwt", "stored"])(
  "blocks anonymous token minting and connection changes with %s runtime authentication",
  async (mode) => {
    const runtimeTokens = new RuntimeTokenService(new MemoryRuntimeTokenStore());
    if (mode === "stored") await runtimeTokens.createToken("existing");
    const auth =
      mode === "jwt"
        ? { verifyRuntimeJwt: async () => false }
        : mode === "static"
          ? { runtimeToken: "runtime-secret" }
          : {};
    const app = createTestServer([apiKeyProvider], { auth, runtimeTokens }).createApp();
    expect((await app.request("/v1/actions")).status).toBe(401);
    const before = await runtimeTokens.listTokens();
    const created = await app.request("/api/runtime-tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "unauthorized" }),
    });
    expect(created.status).toBe(403);
    expect(await runtimeTokens.listTokens()).toEqual(before);
    const connection = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType: "api_key", values: { apiKey: "untrusted" } }),
    });
    expect(connection.status).toBe(403);
    const session = await app.request("/api/auth/session");
    expect(await session.json()).toEqual({ adminAuthConfigured: false, authenticated: false });
  },
);

it("includes actionId metadata when an action request body exceeds the size limit", async () => {
  const app = createTestServer([
    {
      ...apiKeyProvider,
      actions: [echoAction],
    },
  ]).createApp();
  const response = await app.request("/v1/actions/example.echo", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(11 * 1024 * 1024),
    },
    body: JSON.stringify({ input: {} }),
  });
  expect(response.status).toBe(413);
  await expect(response.json()).resolves.toMatchObject({
    success: false,
    errorCode: "payload_too_large",
    meta: { actionId: "example.echo" },
  });
});
