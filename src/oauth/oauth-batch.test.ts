import type {
  CredentialValidationResult,
  OAuthClientConfigFieldDefinition,
  ProviderDefinition,
} from "../core/types.ts";
import type { ProviderOAuthRuntime } from "./oauth-token.ts";

import { afterEach, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog-store.ts";
import { ProviderLoader } from "../providers/provider-loader.ts";
import { ProviderDispatchRequestError } from "../providers/provider-runtime.ts";
import { HttpRequestError } from "../server/api/http-utils.ts";
import { createConnectApp } from "../server/connect-app.ts";
import { TransitFileService } from "../server/files/transit-files.ts";
import { PlainTextSecretCodec } from "../server/secrets/secret-codec-core.ts";
import { SqliteRuntimeDatabase } from "../server/storage/sqlite/runtime-store.ts";

const batchPath = "/api/oauth/authorizations/batch";
const googleTokenUrl = "https://oauth2.googleapis.com/token";
const microsoftTokenUrl = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token";
const databases: SqliteRuntimeDatabase[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

function clientField(key: string, location: "extra" | "secretExtra"): OAuthClientConfigFieldDefinition {
  return { key, label: key, inputType: "text", required: true, secret: location === "secretExtra", location };
}

function oauthProvider(
  service: string,
  tokenUrl: string,
  clientConfigFields?: OAuthClientConfigFieldDefinition[],
): ProviderDefinition {
  return {
    service,
    displayName: service,
    categories: [],
    authTypes: ["oauth2"],
    auth: [
      {
        type: "oauth2",
        authorizationUrl: tokenUrl.replace(/token$/, "authorize"),
        tokenUrl,
        scopes: [`${service}.read`, `${service}.write`],
        requiredScopes: ["openid"],
        tokenEndpointAuthMethod: "client_secret_post",
        clientConfigFields,
      },
    ],
    actions: [],
  };
}

async function setup() {
  const tenant = clientField("tenant", "extra");
  const providers = [
    oauthProvider("gmail", googleTokenUrl),
    oauthProvider("googledrive", googleTokenUrl),
    oauthProvider("googleads", googleTokenUrl, [clientField("developerToken", "secretExtra")]),
    oauthProvider("outlook", microsoftTokenUrl, [tenant]),
    oauthProvider("excel", microsoftTokenUrl, [tenant]),
    oauthProvider("jira", "https://auth.example.com/token"),
    oauthProvider("confluence", "https://auth.example.com/token"),
  ];
  const database = new SqliteRuntimeDatabase(":memory:");
  databases.push(database);
  const exchangeCode = vi.fn<NonNullable<ProviderOAuthRuntime["exchangeCode"]>>(async () => ({
    accessToken: "access",
    refreshToken: "refresh",
    tokenType: "Bearer",
    metadata: {},
  }));
  const revokeAccessToken = vi.fn<NonNullable<ProviderOAuthRuntime["revokeAccessToken"]>>(async () => {});
  const validateCredential = vi.fn<(service: string) => Promise<CredentialValidationResult>>(async () => ({}));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { app } = await createConnectApp({
    logger,
    catalog: createCatalogStore(providers),
    runtimeDatabase: database,
    providerLoader: new ProviderLoader(
      Object.fromEntries(
        providers.map(({ service }) => [
          service,
          async () => ({
            executors: {},
            credentialValidators: { oauth2: () => validateCredential(service) },
            oauth: { exchangeCode, revokeAccessToken },
          }),
        ]),
      ),
    ),
    transitFiles: new TransitFileService({
      rootDir: ".tmp/oauth-batch-tests",
      publicOrigin: "http://localhost",
      ttlSeconds: 60,
      maxBytes: 1024,
    }),
    publicOrigin: "http://localhost",
    secretCodec: new PlainTextSecretCodec(),
  });
  const request = async (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const configure = async (service: string, clientId: string, fields: Record<string, unknown> = {}) => {
    const body = { clientId, clientSecret: "secret", ...fields };
    expect((await request("PUT", `/api/oauth/configs/${service}`, body)).status).toBe(200);
  };
  const start = async (services: unknown, connectionName?: string) => {
    const response = await request("POST", batchPath, { services, connectionName });
    expect(response.status).toBe(200);
    return response.json();
  };
  const callback = async (authorizationUrl: string) =>
    app.request(`/oauth/callback?state=${new URL(authorizationUrl).searchParams.get("state")}&code=code`);
  const connections = async () => (await request("GET", "/api/connections")).json();
  return {
    database,
    logger,
    request,
    configure,
    start,
    callback,
    connections,
    exchangeCode,
    revokeAccessToken,
    validateCredential,
  };
}

it.each([{ services: ["gmail", "googledrive", "googleads"] }, { services: ["googleads", "googledrive", "gmail"] }])(
  "connects services of one app with one sign-in, whatever their order: $services",
  async ({ services }) => {
    const { configure, start, callback, connections, exchangeCode } = await setup();
    await configure("gmail", "app");
    await configure("googledrive", "app");
    await configure("googleads", "app", { requestedScopes: ["ads"], secretExtra: { developerToken: "dev" } });
    const selected: Record<string, string[]> = { gmail: ["gmail.read"], googledrive: ["drive.read", "drive.write"] };

    const { authorizationUrl, signIns } = await start(
      services.map((service) => ({ service, authorizationOptionIds: selected[service] })),
      "work",
    );
    const scopes = new URL(authorizationUrl).searchParams.get("scope")!.split(" ");
    expect(scopes.toSorted()).toEqual(["ads", "drive.read", "drive.write", "gmail.read", "openid"]);
    expect(signIns).toEqual([{ state: expect.any(String), services }]);
    expect((await callback(authorizationUrl)).status).toBe(200);

    expect(exchangeCode).toHaveBeenCalledTimes(1);
    const stored = await connections();
    expect(stored).toHaveLength(3);
    for (const service of services) {
      expect(stored).toContainEqual(
        expect.objectContaining({ service, connectionName: "work", oauthAuthorizationId: signIns[0].state }),
      );
    }
  },
);

it("continues with the next sign-in when services cannot share one", async () => {
  const { configure, start, callback, connections, exchangeCode } = await setup();
  await configure("jira", "atlassian");
  await configure("confluence", "atlassian");
  await configure("gmail", "app");
  await configure("googledrive", "another-app");
  await configure("outlook", "entra", { extra: { tenant: "common" } });
  await configure("excel", "entra", { extra: { tenant: "organizations" } });
  const services = ["jira", "gmail", "confluence", "googledrive", "outlook", "excel"];

  const { authorizationUrl, signIns } = await start(services.map((service) => ({ service })));
  expect(signIns.map((signIn: { services: string[] }) => signIn.services)).toEqual(services.map((name) => [name]));

  let next: string | null = authorizationUrl;
  for (const [index] of services.entries()) {
    const response = await callback(next!);
    expect(response.status).toBe(index < services.length - 1 ? 302 : 200);
    next = response.headers.get("location");
  }
  expect(exchangeCode).toHaveBeenCalledTimes(services.length);
  expect(await connections()).toHaveLength(services.length);
});

it("rejects the whole request before any sign-in when one service is not ready", async () => {
  const { logger, request, configure } = await setup();
  await configure("gmail", "app");
  const reject = async (services: unknown) => {
    const response = await request("POST", batchPath, { services });
    expect(response.status).toBe(400);
    return (await response.json()).error.message;
  };
  expect(await reject([{ service: "gmail" }, { service: "jira" }])).toBe("Configure an OAuth client for jira first.");
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({ services: ["gmail", "jira"], errorCode: "oauth_client_config_required" }),
    "oauth authorization failed",
  );
  expect(await reject([{ service: "gmail" }, { service: "gmail" }])).toBe("services must not repeat a service.");
  expect(await reject([])).toBe("services must not be empty.");
  expect(await reject(["gmail"])).toBe("services must contain objects.");
  expect((await request("POST", batchPath, { services: [{ service: "unknown" }] })).status).toBe(404);
});

it("keeps the services that connected when another one fails", async () => {
  const { configure, start, callback, connections, validateCredential, revokeAccessToken } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  validateCredential.mockImplementation(async (service) => {
    if (service === "googledrive") throw new Error("Drive is unavailable");
    return {};
  });
  const response = await callback((await start([{ service: "googledrive" }, { service: "gmail" }])).authorizationUrl);
  expect(response.status).toBe(400);
  expect((await response.json()).error).toEqual({
    code: "oauth_connection_incomplete",
    message: "Connected gmail. Could not connect googledrive: Drive is unavailable",
  });
  expect(await connections()).toMatchObject([{ service: "gmail" }]);
  expect(revokeAccessToken).not.toHaveBeenCalled();
});

it.each([
  { error: new HttpRequestError("connection_has_subscriptions", "Cancel them first.", 409) },
  { error: new ProviderDispatchRequestError() },
])("names the connected services when another one is refused: $error.message", async ({ error }) => {
  const { database, configure, start, callback, connections } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  const store = database.connectionStore;
  const save = store.setIfCurrentGeneration.bind(store);
  vi.spyOn(store, "setIfCurrentGeneration").mockImplementation(async (service, ...rest) => {
    if (service === "googledrive") throw error;
    return save(service, ...rest);
  });
  const { authorizationUrl } = await start([{ service: "gmail" }, { service: "googledrive" }]);
  const response = await callback(authorizationUrl);
  expect((await response.json()).error).toEqual({
    code: "oauth_connection_incomplete",
    message: `Connected gmail. Could not connect googledrive: ${error.message}`,
  });
  expect(await connections()).toMatchObject([{ service: "gmail" }]);
});

it.each([
  { change: "disconnect", service: "gmail" },
  { change: "disconnect", service: "googledrive" },
  { change: "configure", service: "gmail" },
  { change: "configure", service: "googledrive" },
])("stores nothing after a $change of $service during the sign-in", async ({ change, service }) => {
  const { request, configure, start, callback, connections, exchangeCode } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  const { authorizationUrl } = await start([{ service: "gmail" }, { service: "googledrive" }]);
  if (change === "configure") await configure(service, "another-app");
  else await request("DELETE", `/api/connections/${service}`, {});
  const response = await callback(authorizationUrl);
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("invalid_oauth_state");
  expect(exchangeCode).not.toHaveBeenCalled();
  expect(await connections()).toEqual([]);
});

it("never shares a sign-in between isolation scopes", async () => {
  const { database, configure, start, callback, connections } = await setup();
  await configure("outlook", "entra", { extra: { tenant: "common" } });
  await configure("excel", "entra", { extra: { tenant: "common" } });
  const credential = { authType: "api_key", apiKey: "key", profile: {}, values: {}, metadata: {} } as never;
  await database.connectionStore.set("excel", "work", credential, "tenant-b");
  const { authorizationUrl, signIns } = await start([{ service: "outlook" }, { service: "excel" }], "work");
  expect(signIns).toHaveLength(2);
  await callback((await callback(authorizationUrl)).headers.get("location")!);
  expect(await connections()).toEqual([
    expect.objectContaining({ service: "excel", scope: "tenant-b", oauthAuthorizationId: signIns[1].state }),
    expect.objectContaining({ service: "outlook", oauthAuthorizationId: signIns[0].state }),
  ]);
});

it("revokes a shared grant only with its last connection", async () => {
  const { request, configure, start, callback, revokeAccessToken } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  await callback((await start([{ service: "gmail" }, { service: "googledrive" }])).authorizationUrl);
  const disconnect = async (service: string) =>
    (await (await request("DELETE", `/api/connections/${service}`, { revoke: true })).json()).revoked;

  expect(await disconnect("gmail")).toBe("skipped");
  expect(revokeAccessToken).not.toHaveBeenCalled();
  expect(await disconnect("googledrive")).toBe("done");
  expect(revokeAccessToken).toHaveBeenCalledTimes(1);
});

it("still revokes a connection that had its own sign-in", async () => {
  const { request, configure, callback, revokeAccessToken } = await setup();
  for (const service of ["gmail", "googledrive"]) {
    await configure(service, "app");
    const started = await (await request("POST", "/api/oauth/authorizations", { service })).json();
    expect(Object.keys(started)).toEqual(["authorizationUrl", "state"]);
    await callback(started.authorizationUrl);
  }
  const removed = await request("DELETE", "/api/connections/gmail", { revoke: true });
  expect((await removed.json()).revoked).toBe("done");
  expect(revokeAccessToken).toHaveBeenCalledTimes(1);
});
