import type { CredentialValidators, ProviderDefinition } from "../../core/types.ts";
import type { ProviderOAuthRuntime } from "../../oauth/oauth-token.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { createCatalogStore } from "../../catalog-store.ts";
import { requestAuthorizationCodeToken } from "../../oauth/oauth-token.ts";
import { provider as githubProvider } from "../../providers/github/definition.ts";
import { provider as gmailProvider } from "../../providers/gmail/definition.ts";
import { credentialValidators as gmailValidators } from "../../providers/gmail/executors.ts";
import { provider as driveProvider } from "../../providers/googledrive/definition.ts";
import { credentialValidators as driveValidators } from "../../providers/googledrive/executors.ts";
import { provider as notionProvider } from "../../providers/notion/definition.ts";
import { ProviderLoader } from "../../providers/provider-loader.ts";
import { provider as slackProvider } from "../../providers/slack/definition.ts";
import { slackCredentialValidators } from "../../providers/slack/runtime.ts";
import { createConnectApp } from "../connect-app.ts";
import { TransitFileService } from "../files/transit-files.ts";
import { PlainTextSecretCodec } from "../secrets/secret-codec-core.ts";
import { SqliteRuntimeDatabase } from "../storage/sqlite/runtime-store.ts";

const provider: ProviderDefinition = {
  service: "example",
  displayName: "Example",
  categories: [],
  authTypes: ["oauth2", "api_key", "custom_credential"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://example.com/authorize",
      tokenUrl: "https://example.com/token",
      scopes: ["read"],
      tokenEndpointAuthMethod: "client_secret_post",
    },
    { type: "api_key", label: "API key" },
    {
      type: "custom_credential",
      fields: [{ key: "password", label: "Password", inputType: "password", required: true, secret: true }],
    },
  ],
  actions: [],
};
const databases: SqliteRuntimeDatabase[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const database of databases.splice(0)) database.close();
});

async function setup(
  exchangeCode?: ProviderOAuthRuntime["exchangeCode"],
  auth: { adminToken?: string; runtimeToken?: string } = {},
  definition: ProviderDefinition = provider,
  credentialValidators?: CredentialValidators,
) {
  const database = new SqliteRuntimeDatabase(":memory:");
  databases.push(database);
  await database.oauthClientConfigStore.set({
    service: definition.service,
    clientId: "client",
    clientSecret: "secret",
    extra: {},
    secretExtra: {},
  });
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { app } = await createConnectApp({
    logger,
    catalog: createCatalogStore([definition]),
    runtimeDatabase: database,
    providerLoader: new ProviderLoader({
      [definition.service]: async () => ({
        executors: {},
        credentialValidators,
        oauth: {
          exchangeCode:
            exchangeCode ??
            (async () => ({ accessToken: "access-secret", tokenType: "Bearer", metadata: { scope: "read" } })),
        },
      }),
    }),
    transitFiles: new TransitFileService({
      rootDir: ".tmp/connection-tests",
      publicOrigin: "http://localhost",
      ttlSeconds: 60,
      maxBytes: 1024,
    }),
    publicOrigin: "http://localhost",
    secretCodec: new PlainTextSecretCodec(),
    ...auth,
  });
  const call = async (path: string, body?: unknown, token = auth.adminToken) =>
    app.request(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const start = async () => (await (await call(`/v1/connections/${definition.service}/connect`, {})).json()).data;
  return { app, database, call, start, logger };
}

it("reports console OAuth validation failure without saving a connection or losing client configuration", async () => {
  const { call, database } = await setup(undefined, {}, provider, {
    async oauth2() {
      throw new Error("profile unavailable");
    },
  });
  const config = await database.oauthClientConfigStore.get("example");
  const authorization = await call("/api/oauth/authorizations", { service: "example" });
  const { state } = await authorization.json();
  const callback = await call(`/oauth/callback?state=${state}&code=code`);

  expect(callback.status).toBe(400);
  await expect(callback.json()).resolves.toMatchObject({
    error: { code: "credential_verification_failed", message: "profile unavailable" },
  });
  await expect((await call("/api/connections")).json()).resolves.toEqual([]);
  await expect(database.oauthClientConfigStore.get("example")).resolves.toEqual(config);
});

it("marks a managed OAuth request failed when credential validation fails", async () => {
  const { call, start } = await setup(undefined, {}, provider, {
    async oauth2() {
      throw new Error("profile unavailable");
    },
  });
  const request = await start();
  expect((await call(`/oauth/callback?state=${request.stateHandle}&code=code`)).status).toBe(400);
  await expect((await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).resolves.toMatchObject({
    data: { status: "failed" },
  });
  await expect((await call("/api/connections")).json()).resolves.toEqual([]);
});

describe("shared personal connection API", () => {
  it("returns an independent request ID and persists the exact connected app after callback consumption", async () => {
    const { call, start, database } = await setup();
    const request = await start();
    expect(request).toMatchObject({
      status: "initiated",
      authorizationUrl: expect.any(String),
      expiresAt: expect.any(String),
    });
    expect(request.connectionRequestId).not.toBe(request.stateHandle);
    const poll = `/v1/connection-requests/${request.connectionRequestId}`;
    expect((await (await call(poll)).json()).data.status).toBe("initiated");
    expect((await call(`/oauth/callback?state=${request.stateHandle}&code=code`)).status).toBe(200);
    const response = await call(poll);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const result = (await response.json()).data;
    expect(result).toMatchObject({ status: "connected", errorCode: null, appId: expect.any(String) });
    expect((await database.connectionStore.list())[0].id).toBe(result.appId);
    const detail = (await (await call(`/v1/connections/by-id/${result.appId}`)).json()).data;
    expect(detail).toMatchObject({ id: result.appId, status: "active", authType: "oauth2" });
    expect(JSON.stringify(detail)).not.toContain("access-secret");
    expect((await call(`/oauth/callback?state=${request.stateHandle}&code=again`)).status).toBe(400);
    expect((await (await call(poll)).json()).data).toEqual(result);
  });

  it("supersedes unclaimed requests and records denied authorization without upstream secrets", async () => {
    const { call, start } = await setup();
    const first = await start();
    const second = await start();
    expect((await (await call(`/v1/connection-requests/${first.connectionRequestId}`)).json()).data).toMatchObject({
      status: "failed",
      errorCode: "request_superseded",
    });
    expect((await call(`/oauth/callback?state=${first.stateHandle}&code=old`)).status).toBe(400);
    await call(`/oauth/callback?state=${second.stateHandle}&error=access_denied&error_description=secret-value`);
    const result = (await (await call(`/v1/connection-requests/${second.connectionRequestId}`)).json()).data;
    expect(result).toMatchObject({ status: "failed", errorCode: "invalid_input", appId: null });
    expect(JSON.stringify(result)).not.toContain("secret-value");
  });

  it("expires pending requests and keeps terminal results for the retention window", async () => {
    vi.useFakeTimers();
    const { call, start } = await setup();
    const request = await start();
    vi.setSystemTime(Date.parse(request.expiresAt));
    expect((await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data.status).toBe(
      "expired",
    );
    expect((await call(`/oauth/callback?state=${request.stateHandle}&code=late`)).status).toBe(400);
    vi.setSystemTime(Date.parse(request.expiresAt) + 86_400_000);
    const expired = await call(`/v1/connection-requests/${request.connectionRequestId}`);
    expect(expired.status).toBe(404);
    expect((await expired.json()).errorCode).toBe("connection_request_not_found");
  });

  it.each([
    ["api_key", { apiKey: "replacement" }],
    ["custom_credential", { password: "replacement" }],
  ] as const)("keeps the connection comment on a console %s update", async (authType, values) => {
    const { app, call, database } = await setup();
    const path = authType === "api_key" ? "api-key" : "custom-credential";
    const input = authType === "api_key" ? { apiKey: "first" } : { values: { password: "first" } };
    const created = await call(`/v1/connections/example/connect/${path}`, { ...input, comment: "Billing" });
    expect(created.status).toBe(200);
    const [stored] = await database.connectionStore.list();
    const updated = await app.request("/api/connections/example", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authType, connectionName: stored!.connectionName, values }),
    });
    expect(updated.status).toBe(200);
    expect((await (await call("/v1/connections")).json()).data).toMatchObject([{ id: stored!.id, comment: "Billing" }]);
  });

  it("creates distinct API-key connections and replaces credentials without changing the ID", async () => {
    const { call, database } = await setup();
    const create = async (apiKey: string) =>
      (await (await call("/v1/connections/example/connect/api-key", { apiKey, comment: "My key" })).json()).data;
    const first = await create("first");
    const second = await create("second");
    expect(first.id).not.toBe(second.id);
    const replaced = (
      await (
        await call(`/v1/connections/by-id/${first.id}/connect/api-key`, { apiKey: "replacement", comment: null })
      ).json()
    ).data;
    expect(replaced).toMatchObject({ id: first.id, comment: null });
    expect((await database.connectionStore.list()).find((item) => item.id === first.id)?.credential).toMatchObject({
      apiKey: "replacement",
    });
    expect((await call("/v1/connections/by-id/missing/connect/api-key", { apiKey: "x" })).status).toBe(404);
    expect((await call("/v1/connections/example/connect/api-key", { apiKey: 123 })).status).toBe(400);
    expect(
      (await call("/v1/connections/example/connect/custom-credential", { values: { password: "secret" } })).status,
    ).toBe(200);
  });

  it("keeps the original app ID when OAuth is reconnected", async () => {
    const { call, start } = await setup();
    const first = await start();
    await call(`/oauth/callback?state=${first.stateHandle}&code=first`);
    const appId = (await (await call(`/v1/connection-requests/${first.connectionRequestId}`)).json()).data.appId;
    const reconnect = (await (await call(`/v1/connections/by-id/${appId}/connect`, {})).json()).data;
    await call(`/oauth/callback?state=${reconnect.stateHandle}&code=second`);
    expect((await (await call(`/v1/connection-requests/${reconnect.connectionRequestId}`)).json()).data).toMatchObject({
      status: "connected",
      appId,
    });
  });

  it("does not recreate a connection deleted while its reconnect request was pending", async () => {
    const { call, start, database } = await setup();
    const first = await start();
    await call(`/oauth/callback?state=${first.stateHandle}&code=first`);
    const original = (await database.connectionStore.list())[0];
    const reconnect = (await (await call(`/v1/connections/by-id/${original.id}/connect`, {})).json()).data;
    await database.connectionStore.delete(original.service, original.connectionName);
    expect((await call(`/oauth/callback?state=${reconnect.stateHandle}&code=second`)).status).toBe(400);
    expect(await database.connectionStore.list()).toEqual([]);
    expect((await (await call(`/v1/connection-requests/${reconnect.connectionRequestId}`)).json()).data.status).toBe(
      "failed",
    );
  });

  it("requires management credentials even when an execution token is valid", async () => {
    const { call } = await setup(undefined, { adminToken: "admin", runtimeToken: "runtime" });
    expect((await call("/v1/connections", undefined, "runtime")).status).toBe(401);
    expect((await call("/v1/connections")).status).toBe(200);
    const restricted = await setup(undefined, { runtimeToken: "runtime" });
    expect((await restricted.call("/v1/connections", undefined, "runtime")).status).toBe(403);
  });

  it.each([undefined, "https://client.example/done"])(
    "logs token exchange failure without echoed credentials with return URI %s",
    async (returnUri) => {
      const { call, logger } = await setup(async ({ code, clientConfig, createError }) => {
        throw createError(`Rejected code=${code} client_secret=${clientConfig.clientSecret}`);
      });
      const request = (await (await call("/v1/connections/example/connect", { returnUri })).json()).data;
      const response = await call(`/oauth/callback?state=${request.stateHandle}&code=private-code`);
      expect(response.status).toBe(returnUri ? 302 : 400);
      const result = (await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data;
      expect(result).toMatchObject({ status: "failed", errorCode: "provider_error" });
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        {
          path: "/oauth/callback",
          hasState: true,
          hasCode: true,
          errorCode: "provider_error",
          causeCode: "oauth_token_exchange_failed",
        },
        "oauth callback failed",
      );
      const output = JSON.stringify({
        result,
        logs: logger.warn.mock.calls,
        response: response.headers.get("location") ?? (await response.text()),
      });
      expect(output).not.toContain("private-code");
      expect(output).not.toContain("secret");
      expect(output).not.toContain(request.stateHandle);
    },
  );
});

it.each([undefined, "https://client.example/done"])(
  "logs the underlying validation failure with return URI %s",
  async (returnUri) => {
    const message = "GET /v1/profile does not support oauth access yet; token=access-secret";
    const { call, logger, database } = await setup(undefined, {}, provider, {
      async oauth2() {
        throw new Error(message);
      },
    });
    const request = (await (await call("/v1/connections/example/connect", { returnUri })).json()).data;
    const response = await call(`/oauth/callback?state=${request.stateHandle}&code=private-code`);
    expect(response.status).toBe(returnUri ? 302 : 400);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      {
        path: "/oauth/callback",
        hasState: true,
        hasCode: true,
        errorCode: "provider_error",
        causeCode: "credential_verification_failed",
      },
      "oauth callback failed",
    );
    const result = (await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data;
    expect(result).toMatchObject({
      status: "failed",
      errorCode: "provider_error",
      errorMessage: "OAuth connection failed.",
    });
    expect(JSON.stringify(result)).not.toContain(message);
    expect(response.headers.get("location") ?? (await response.text())).not.toContain(message);
    expect(await database.connectionStore.list()).toEqual([]);
    const logs = JSON.stringify(logger.warn.mock.calls);
    expect(logs).not.toContain(message);
    expect(logs).not.toContain("access-secret");
    expect(logs).not.toContain("private-code");
    expect(logs).not.toContain(request.stateHandle);
  },
);

it("preserves requested scopes and always includes required identity scopes", async () => {
  const { call } = await setup(undefined, {}, { ...githubProvider, service: "example", actions: [] });
  const response = await call("/v1/connections/example/connect", { authorizationOptionIds: ["repo"] });
  expect(response.status).toBe(200);
  const url = new URL((await response.json()).data.authorizationUrl);
  expect(new Set(url.searchParams.get("scope")?.split(" "))).toEqual(new Set(["repo", "read:user"]));
  const custom = await call("/v1/connections/example/connect", {
    authorizationOptionIds: [" unknown ", "unknown", "", " "],
  });
  expect(custom.status).toBe(200);
  expect(new URL((await custom.json()).data.authorizationUrl).searchParams.get("scope")).toBe("unknown read:user");
});

it.each([undefined, "", "read", "read:user repo extra"])(
  "connects when the provider reports a different scope set: %s",
  async (scope) => {
    const { call, database } = await setup(
      async () => ({ accessToken: "access-secret", tokenType: "Bearer", metadata: { scope } }),
      {},
      { ...githubProvider, service: "example", actions: [] },
    );
    const request = (await (await call("/v1/connections/example/connect", { authorizationOptionIds: [] })).json()).data;
    expect(new URL(request.authorizationUrl).searchParams.get("scope")).toBe("read:user");
    await call(`/oauth/callback?state=${request.stateHandle}&code=code`);
    expect((await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data).toMatchObject({
      status: "connected",
    });
    const [connection] = await database.connectionStore.list();
    expect(connection).toMatchObject({
      credential: { profile: { grantedScopes: scope ? scope.split(" ") : [] } },
    });
  },
);

it("returns to the caller with success and safe failure parameters", async () => {
  const { call } = await setup();
  const create = async () =>
    (await (await call("/v1/connections/example/connect", { returnUri: "https://client.example/done?keep=1" })).json())
      .data;
  const success = await create();
  const response = await call(`/oauth/callback?state=${success.stateHandle}&code=code`);
  expect(response.status).toBe(302);
  const successUrl = new URL(response.headers.get("location")!);
  expect(Object.fromEntries(successUrl.searchParams)).toEqual({ keep: "1", status: "success", service: "example" });
  const denied = await create();
  const failure = await call(
    `/oauth/callback?state=${denied.stateHandle}&error=access_denied&error_description=secret`,
  );
  expect(failure.status).toBe(302);
  const failureUrl = new URL(failure.headers.get("location")!);
  expect(failureUrl.searchParams.get("status")).toBe("error");
  expect(failureUrl.searchParams.get("code")).toBe("invalid_input");
  expect(failureUrl.toString()).not.toContain("secret");
  expect((await call("/v1/connections/example/connect", { returnUri: "javascript:alert(1)" })).status).toBe(400);
});

it("returns a console connection request to the caller with success and safe failure parameters", async () => {
  const { call } = await setup();
  const create = async (connectionName: string, returnUri: string) =>
    call("/api/oauth/connection-requests", { service: "example", connectionName, returnUri });
  const success = await (await create("console-success", "https://client.example/done?keep=1")).json();
  const response = await call(`/oauth/callback?state=${success.stateHandle}&code=code`);
  expect(response.status).toBe(302);
  const successUrl = new URL(response.headers.get("location")!);
  expect(Object.fromEntries(successUrl.searchParams)).toEqual({ keep: "1", status: "success", service: "example" });
  const denied = await (await create("console-denied", "https://client.example/done")).json();
  const failure = await call(
    `/oauth/callback?state=${denied.stateHandle}&error=access_denied&error_description=secret`,
  );
  expect(failure.status).toBe(302);
  const failureUrl = new URL(failure.headers.get("location")!);
  expect(failureUrl.searchParams.get("status")).toBe("error");
  expect(failureUrl.searchParams.get("code")).toBe("invalid_input");
  expect(failureUrl.toString()).not.toContain("secret");
  expect((await create("console-unsafe", "javascript:alert(1)")).status).toBe(400);
});

it("lets a claimed callback finish after expiry and a newer request", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { call, start } = await setup(async () => {
    started.resolve();
    await release.promise;
    return { accessToken: "secret", tokenType: "Bearer", metadata: {} };
  });
  const first = await start();
  const callback = call(`/oauth/callback?state=${first.stateHandle}&code=code`);
  await started.promise;
  const second = await start();
  expect((await (await call(`/v1/connection-requests/${first.connectionRequestId}`)).json()).data.status).toBe(
    "initiated",
  );
  vi.setSystemTime(Date.parse(first.expiresAt) + 1);
  expect((await (await call(`/v1/connection-requests/${first.connectionRequestId}`)).json()).data.status).toBe(
    "expired",
  );
  release.resolve();
  expect((await callback).status).toBe(200);
  expect((await (await call(`/v1/connection-requests/${first.connectionRequestId}`)).json()).data.status).toBe(
    "connected",
  );
  expect((await (await call(`/v1/connection-requests/${second.connectionRequestId}`)).json()).data.status).toBe(
    "expired",
  );
});

it("does not save credentials when a callback is cancelled during token exchange", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { app, start, database, call } = await setup(async () => {
    started.resolve();
    await release.promise;
    return { accessToken: "secret", tokenType: "Bearer", metadata: {} };
  });
  const request = await start();
  const abort = new AbortController();
  const callback = app.request(`/oauth/callback?state=${request.stateHandle}&code=code`, { signal: abort.signal });
  await started.promise;
  abort.abort();
  release.resolve();
  await callback;
  expect(await database.connectionStore.list()).toEqual([]);
  expect((await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data.status).toBe(
    "failed",
  );
});

it.each([-1000, 30_000])("reports reauthorization needs for an expiry offset of %i ms", async (offset) => {
  const { call, start } = await setup(async () => ({
    accessToken: "secret",
    tokenType: "Bearer",
    expiresAt: new Date(Date.now() + offset).toISOString(),
    metadata: {},
  }));
  const request = await start();
  await call(`/oauth/callback?state=${request.stateHandle}&code=code`);
  const result = (await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data;
  expect(result.status).toBe("connected");
  expect((await (await call(`/v1/connections/by-id/${result.appId}`)).json()).data.status).toBe("reauth_required");
  expect((await (await call("/v1/connections?status=active")).json()).data).toEqual([]);
  expect((await (await call("/v1/connections?status=reauth_required")).json()).data).toHaveLength(1);
});

it("preserves existing credentials when provider validation rejects a replacement", async () => {
  const { call, database } = await setup(undefined, {}, provider, {
    apiKey: async ({ apiKey }) => {
      if (apiKey === "bad") throw new Error("Rejected credentials");
    },
    oauth2: async () => {
      throw new Error("Rejected OAuth token");
    },
  });
  const original = (await (await call("/v1/connections/example/connect/api-key", { apiKey: "valid" })).json()).data;
  expect((await call(`/v1/connections/by-id/${original.id}/connect/api-key`, { apiKey: "bad" })).status).toBe(400);
  expect((await database.connectionStore.list())[0].credential).toMatchObject({ apiKey: "valid" });
  const request = (await (await call("/v1/connections/example/connect", {})).json()).data;
  await call(`/oauth/callback?state=${request.stateHandle}&code=code`);
  expect((await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data.status).toBe(
    "failed",
  );
  expect(await database.connectionStore.list()).toHaveLength(1);
});

it("does not overwrite credentials when a synchronous replacement loses a validation race", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { call, database } = await setup(undefined, {}, provider, {
    apiKey: async ({ apiKey }) => {
      if (apiKey === "slow") {
        started.resolve();
        await release.promise;
      }
    },
  });
  const original = (await (await call("/v1/connections/example/connect/api-key", { apiKey: "original" })).json()).data;
  const pending = call(`/v1/connections/by-id/${original.id}/connect/api-key`, { apiKey: "slow" });
  await started.promise;
  expect((await call(`/v1/connections/by-id/${original.id}/connect/api-key`, { apiKey: "winner" })).status).toBe(200);
  release.resolve();
  const conflict = await pending;
  expect(conflict.status).toBe(409);
  expect((await conflict.json()).errorCode).toBe("request_key_conflict");
  expect((await database.connectionStore.list())[0].credential).toMatchObject({ apiKey: "winner" });
});

it("connects Slack using granted scopes from the nested user token response", async () => {
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://slack.com/api/oauth.v2.user.access") {
      return Response.json({
        ok: true,
        access_token: "xoxp-user-token",
        token_type: "user",
        authed_user: { id: "U12345", scope: "channels:read,users:read" },
        team: { id: "T12345" },
      });
    }
    expect(url).toBe("https://slack.com/api/auth.test");
    return Response.json({ ok: true, user_id: "U12345", team_id: "T12345", team: "Workspace" });
  });
  vi.stubGlobal("fetch", fetcher);
  const { call } = await setup(
    async () =>
      requestAuthorizationCodeToken({
        clientId: "client",
        clientSecret: "secret",
        code: "code",
        redirectUri: "http://localhost/oauth/callback",
        tokenUrl: "https://slack.com/api/oauth.v2.user.access",
        tokenEndpointAuthMethod: "client_secret_post",
        createError: (message) => new Error(message),
      }),
    {},
    { ...slackProvider, service: "example", actions: [] },
    slackCredentialValidators,
  );
  const started = await (await call("/v1/connections/example/connect", {})).json();
  expect(started).toMatchObject({ success: true });
  const request = started.data;
  const callback = await call(`/oauth/callback?state=${request.stateHandle}&code=code`);
  expect(callback.status).toBe(200);
  const result = (await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data;
  expect(result.status).toBe("connected");
  const connection = (await (await call(`/v1/connections/by-id/${result.appId}`)).json()).data;
  expect(connection.scopes).toEqual(["channels:read", "users:read"]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ["template-page-id", { duplicatedTemplateId: "template-page-id" }],
  [undefined, undefined],
  [null, undefined],
  ["", undefined],
  [42, undefined],
])("reads only the safe Notion OAuth template field for %j", async (templateId, expected) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        access_token: "notion-access-secret",
        refresh_token: "notion-refresh-secret",
        client_secret: "notion-client-secret",
        token_type: "bearer",
        duplicated_template_id: templateId,
        arbitrary_field: "private-metadata",
      }),
    ),
  );
  const { call, start, database } = await setup(
    async () =>
      requestAuthorizationCodeToken({
        clientId: "client",
        clientSecret: "secret",
        code: "code",
        redirectUri: "http://localhost/oauth/callback",
        tokenUrl: "https://api.notion.com/v1/oauth/token",
        tokenEndpointAuthMethod: "client_secret_basic",
        tokenRequestFormat: "json",
        createError: (message) => new Error(message),
      }),
    {},
    { ...notionProvider, actions: [] },
  );
  const request = await start();
  expect((await call(`/oauth/callback?state=${request.stateHandle}&code=code`)).status).toBe(200);
  const result = (await (await call(`/v1/connection-requests/${request.connectionRequestId}`)).json()).data;
  expect(result.status).toBe("connected");
  const stored = (await database.connectionStore.list())[0];
  expect(stored?.credential).toMatchObject({ metadata: { arbitrary_field: "private-metadata" } });
  if (templateId !== undefined)
    expect(stored?.credential).toMatchObject({ metadata: { duplicated_template_id: templateId } });
  const detail = (await (await call(`/v1/connections/by-id/${result.appId}`)).json()).data;
  const list = (await (await call("/v1/connections")).json()).data;
  expect(detail.notion).toEqual(expected);
  expect(list).toEqual([detail]);
  if (!expected) expect(detail).not.toHaveProperty("notion");
  for (const secret of [
    "notion-access-secret",
    "notion-refresh-secret",
    "notion-client-secret",
    "private-metadata",
    "metadata",
  ]) {
    expect(JSON.stringify(detail)).not.toContain(secret);
  }
});

it("does not expose Notion fields for another provider or internal integration tokens", async () => {
  const metadata = { duplicated_template_id: "template-page-id" };
  const other = await setup(async () => ({ accessToken: "secret", tokenType: "Bearer", metadata }));
  const request = await other.start();
  await other.call(`/oauth/callback?state=${request.stateHandle}&code=code`);
  expect((await (await other.call("/v1/connections")).json()).data[0]).not.toHaveProperty("notion");
  const notion = await setup(
    undefined,
    {},
    { ...notionProvider, actions: [] },
    {
      apiKey: async () => ({ metadata }),
    },
  );
  const response = await notion.call("/v1/connections/notion/connect/api-key", { apiKey: "internal-secret" });
  expect(response.status).toBe(200);
  expect((await response.json()).data).not.toHaveProperty("notion");
});

it("accepts the SP-API authorization code alias only with a valid unconsumed OAuth state", async () => {
  const { call, start } = await setup();
  expect((await call("/oauth/callback?state=unknown&spapi_oauth_code=amazon-code")).status).toBe(400);
  const request = await start();
  expect(
    (
      await call(
        `/oauth/callback?state=${request.stateHandle}&code=&spapi_oauth_code=amazon-code&selling_partner_id=seller`,
      )
    ).status,
  ).toBe(200);
  expect((await call(`/oauth/callback?state=${request.stateHandle}&spapi_oauth_code=again`)).status).toBe(400);
});

// Exercise real provider validators through both console entry points, including the callback and reconnect.
describe.each([
  {
    definition: gmailProvider,
    validators: gmailValidators,
    businessScope: "https://www.googleapis.com/auth/gmail.send",
  },
  {
    definition: driveProvider,
    validators: driveValidators,
    businessScope: "https://www.googleapis.com/auth/drive.file",
  },
])("Google identity connection: $definition.service", ({ definition, validators, businessScope }) => {
  it.each([
    { path: "/api/oauth/authorizations", selection: "saved" },
    { path: "/api/oauth/authorizations", selection: "empty" },
    { path: "/api/oauth/authorizations", selection: "limited" },
    { path: "/api/oauth/connection-requests", selection: "saved" },
    { path: "/api/oauth/connection-requests", selection: "empty" },
    { path: "/api/oauth/connection-requests", selection: "limited" },
  ])("connects and reconnects with $selection scopes through $path", async ({ path, selection }) => {
    const { service } = definition;
    const auth = definition.auth.find((auth) => auth.type == "oauth2")!;
    const savedScopes = [...new Set([...auth.scopes, businessScope])];
    const requested = selection == "saved" ? undefined : selection == "empty" ? [] : [businessScope];
    const expectedScopes = [...new Set([...(requested ?? savedScopes), ...auth.requiredScopes!])];
    const { call, database } = await setup(
      async () => ({ accessToken: "google-token", tokenType: "Bearer", metadata: {} }),
      {},
      { ...definition, actions: [] },
      validators,
    );
    await database.oauthClientConfigStore.set({
      service,
      clientId: "client",
      clientSecret: "secret",
      requestedScopes: savedScopes,
      extra: {},
      secretExtra: {},
    });
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://openidconnect.googleapis.com/v1/userinfo");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer google-token");
      return Response.json({ sub: "google-sub", email: "user@example.com", name: "User" });
    });
    vi.stubGlobal("fetch", fetcher);
    const input = { service, connectionName: "personal", authorizationOptionIds: requested };
    const first = await call(path, input);
    expect(first.status).toBe(200);
    const url = new URL((await first.json()).authorizationUrl);
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(expectedScopes);
    expect((await call(`/oauth/callback?state=${url.searchParams.get("state")}&code=first`)).status).toBe(200);
    const original = await database.connectionStore.get(service, "personal");
    expect(original).toMatchObject({ credential: { profile: { accountId: "user@example.com", grantedScopes: [] } } });

    const reconnect = await call("/api/oauth/connection-requests", { ...input, appId: original!.id });
    expect(reconnect.status).toBe(200);
    const reconnectUrl = new URL((await reconnect.json()).authorizationUrl);
    expect(reconnectUrl.searchParams.get("scope")?.split(" ")).toEqual(expectedScopes);
    expect((await call(`/oauth/callback?state=${reconnectUrl.searchParams.get("state")}&code=second`)).status).toBe(
      200,
    );
    expect((await database.connectionStore.get(service, "personal"))?.id).toBe(original!.id);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
