import type {
  CredentialValidationResult,
  OAuthClientConfigFieldDefinition,
  ProviderDefinition,
} from "../core/types.ts";
import type { ProviderOAuthRuntime } from "./oauth-token.ts";

import { afterEach, expect, it, vi } from "vitest";
import { createCatalogStore } from "../catalog-store.ts";
import { provider as gmail } from "../providers/gmail/definition.ts";
import { provider as drive } from "../providers/googledrive/definition.ts";
import { provider as sheets } from "../providers/googlesheets/definition.ts";
import { ProviderLoader } from "../providers/provider-loader.ts";
import { createConnectApp } from "../server/connect-app.ts";
import { TransitFileService } from "../server/files/transit-files.ts";
import { PlainTextSecretCodec } from "../server/secrets/secret-codec-core.ts";
import { RuntimeTokenService } from "../server/storage/runtime-token-service.ts";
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
        sharedAuthorization: tokenUrl === googleTokenUrl ? "google-workspace-v1" : undefined,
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

async function setup(realDefinitions = false, oauthClientEnvironment: Record<string, string> = {}) {
  const tenant = clientField("tenant", "extra");
  const providers = [
    ...[gmail, drive, sheets].map(({ service, auth }) => {
      const provider = oauthProvider(service, googleTokenUrl);
      return realDefinitions
        ? { ...provider, auth: auth?.filter((definition) => definition.type === "oauth2") }
        : provider;
    }),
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
  const refreshAccessToken = vi.fn<NonNullable<ProviderOAuthRuntime["refreshAccessToken"]>>(async () => ({
    accessToken: "fresh",
    tokenType: "Bearer",
    metadata: {},
  }));
  const revokeAccessToken = vi.fn<NonNullable<ProviderOAuthRuntime["revokeAccessToken"]>>(async () => {});
  const validateCredential = vi.fn<(service: string) => Promise<CredentialValidationResult>>(async (service) => ({
    profile: { accountId: "user", displayName: service },
    metadata: { currentAccount: { sub: "same-user" } },
  }));
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { app } = await createConnectApp({
    adminToken: "batch-test-admin",
    oauthClientEnvironment,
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
            oauth: { exchangeCode, revokeAccessToken, refreshAccessToken },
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
      headers: { "authorization": "Bearer batch-test-admin", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const configure = async (service: string, clientId: string, fields: Record<string, unknown> = {}) => {
    const body = { clientId, clientSecret: "secret", ...fields };
    expect((await request("PUT", `/api/oauth/configs/${service}`, body)).status).toBe(200);
  };
  const start = async (
    services: { service: string; authorizationOptionIds?: string[] }[],
    connectionName?: string,
    share = false,
  ) => {
    const body = { services, connectionName };
    const preview = share
      ? await request("POST", batchPath + "/preview", { ...body, sharedGroups: [services.map((s) => s.service)] })
      : undefined;
    if (preview) expect(preview.status).toBe(200);
    const response = await request("POST", batchPath, preview ? { planId: (await preview.json()).planId } : body);
    expect(response.status).toBe(200);
    return response.json();
  };
  const callback = async (authorizationUrl: string) =>
    app.request(`/oauth/callback?state=${new URL(authorizationUrl).searchParams.get("state")}&code=code`);
  const connections = async () => (await request("GET", "/api/connections")).json();
  return {
    app,
    database,
    logger,
    request,
    configure,
    start,
    callback,
    connections,
    exchangeCode,
    refreshAccessToken,
    revokeAccessToken,
    validateCredential,
  };
}

it.each([
  { services: ["gmail", "googledrive", "googlesheets"] },
  { services: ["googlesheets", "googledrive", "gmail"] },
])("connects services of one app with one sign-in, whatever their order: $services", async ({ services }) => {
  const { configure, start, callback, connections, exchangeCode } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  await configure("googlesheets", "app", { requestedScopes: ["sheets"] });
  const selected: Record<string, string[]> = { gmail: ["gmail.read"], googledrive: ["drive.read", "drive.write"] };

  const { authorizationUrl, signIns } = await start(
    services.map((service) => ({ service, authorizationOptionIds: selected[service] })),
    "work",
    true,
  );
  const scopes = new URL(authorizationUrl).searchParams.get("scope")!.split(" ");
  expect(scopes.toSorted()).toEqual(["drive.read", "drive.write", "gmail.read", "openid", "sheets"]);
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
});

it("reuses an existing client without sharing consent or persisting its secret twice", async () => {
  const { request, configure, start, callback, exchangeCode, database, revokeAccessToken } = await setup(true);
  await configure("gmail", "google", { clientSecret: "only-stored-once", requestedScopes: ["openid"] });
  const configs = async () =>
    (await (await request("GET", "/api/oauth/configs")).json()) as {
      service: string;
      clientRef?: string;
      clientOptions?: { id: string; services: string[] }[];
      requestedScopes?: string[];
    }[];
  const options = (await configs()).find((c) => c.service === "googledrive")!.clientOptions!;
  expect(options).toHaveLength(1);
  const body = { clientId: "google", clientRef: options[0]!.id, requestedScopes: ["profile"] };
  expect((await request("PUT", "/api/oauth/configs/jira", body)).status).toBe(400);
  expect((await request("PUT", "/api/oauth/configs/googledrive", body)).status).toBe(200);
  const listing = await configs();
  const gmail = listing.find((c) => c.service === "gmail")!;
  const drive = listing.find((c) => c.service === "googledrive")!;
  expect(gmail.clientRef).toBeTruthy();
  expect(gmail.clientRef).toBe(drive.clientRef);
  expect(gmail.requestedScopes).toEqual(["openid"]);
  expect(drive.requestedScopes).toEqual(["profile"]);
  expect(JSON.stringify(listing)).not.toContain("only-stored-once");
  expect(await database.providerClients.list()).toHaveLength(1);
  const services = [{ service: "gmail" }, { service: "googledrive" }];
  for (const { service } of services)
    expect(await database.oauthClientConfigStore.get(service)).toMatchObject({
      clientSecret: "",
      clientRef: gmail.clientRef,
    });
  const { authorizationUrl, signIns } = await start(services);
  expect(signIns).toHaveLength(2);
  const next = await callback(authorizationUrl);
  expect((await callback(next.headers.get("location")!)).status).toBe(200);
  expect(exchangeCode).toHaveBeenCalledTimes(2);
  for (const row of await database.connectionStore.list())
    expect(row.credential).toMatchObject({
      authType: "oauth2",
      metadata: { oauthClientConfig: { clientRef: gmail.clientRef, clientSecret: "" } },
    });
  const remove = () => request("DELETE", "/api/oauth/clients/" + gmail.clientRef);
  expect((await remove()).status).toBe(409);
  await configure("gmail", "google", { clientRef: gmail.clientRef, clientSecret: "rotated" });
  for (const { service } of services) await request("DELETE", "/api/oauth/configs/" + service);
  expect((await remove()).status).toBe(409);
  await request("DELETE", "/api/connections/googledrive", { revoke: true });
  expect(revokeAccessToken).not.toHaveBeenCalled();
  await request("DELETE", "/api/connections/gmail", { revoke: true });
  expect(revokeAccessToken.mock.calls[0]?.[0].clientConfig.clientSecret).toBe("rotated");
  expect((await remove()).status).toBe(200);
});

it("binds a shared grant to its original client across rotation and changes to service defaults", async () => {
  const { request, configure, start, callback, database, revokeAccessToken, refreshAccessToken, exchangeCode } =
    await setup(true);
  await configure("gmail", "one", { clientName: "Work" });
  const [client] = await database.providerClients.list();
  const clientRef = client!.id;
  const link = (fields: Record<string, unknown>) =>
    request("PUT", "/api/oauth/configs/googledrive", { clientId: "one", clientRef, ...fields });
  expect((await link({ clientId: "other" })).status).toBe(400);
  expect((await link({ clientSecret: "override" })).status).toBe(400);
  expect((await link({})).status).toBe(200);
  const services = [{ service: "gmail" }, { service: "googledrive" }];
  const stale = await start(services, undefined, true);
  expect((await link({ clientSecret: "replaced" })).status).toBe(200);
  expect((await callback(stale.authorizationUrl)).status).toBe(400);
  expect(exchangeCode).not.toHaveBeenCalled();
  exchangeCode.mockResolvedValueOnce({
    accessToken: "expired",
    refreshToken: "refresh",
    tokenType: "Bearer",
    expiresAt: new Date(0).toISOString(),
    metadata: {},
  });
  expect((await callback((await start(services, undefined, true)).authorizationUrl)).status).toBe(200);
  expect((await link({ clientSecret: "latest" })).status).toBe(200);
  await configure("gmail", "two", { clientName: "Other" });
  await request("DELETE", "/api/oauth/configs/googledrive");
  expect((await request("DELETE", "/api/oauth/clients/" + clientRef)).status).toBe(409);
  await request("DELETE", "/api/connections/googledrive");
  await request("DELETE", "/api/connections/gmail", { revoke: true });
  expect(refreshAccessToken.mock.calls[0]?.[0].clientConfig).toMatchObject({ clientId: "one", clientSecret: "latest" });
  expect(revokeAccessToken.mock.calls[0]?.[0].clientConfig.clientSecret).toBe("latest");
  expect((await request("DELETE", "/api/oauth/clients/" + clientRef)).status).toBe(200);
});

it("reuses a deployment client by reference without writing the deployment secret", async () => {
  const { request, start, callback, database, exchangeCode } = await setup(true, {
    OAUTH_GMAIL_CLIENT_ID: "env",
    OAUTH_GMAIL_CLIENT_SECRET: "deployment-secret",
  });
  const body = { clientId: "env", clientRef: "env:gmail" };
  expect((await request("PUT", "/api/oauth/configs/googledrive", body)).status).toBe(200);
  expect((await request("PUT", "/api/oauth/configs/googledrive", { ...body, clientSecret: "bad" })).status).toBe(400);
  const { authorizationUrl } = await start([{ service: "gmail" }, { service: "googledrive" }], undefined, true);
  expect((await callback(authorizationUrl)).status).toBe(200);
  expect(exchangeCode.mock.calls[0]?.[0].clientConfig.clientSecret).toBe("deployment-secret");
  expect(await database.providerClients.list()).toEqual([]);
  expect(await database.oauthClientConfigStore.get("googledrive")).toMatchObject({
    clientSecret: "",
    clientRef: "env:gmail",
  });
  const row = await database.connectionStore.get("gmail", "default");
  if (!row || row.credential?.authType !== "oauth_grant") throw new Error("Missing grant");
  const grant = await database.connectionStore.grants.read({
    id: row.id,
    revision: row.revision,
    grantId: row.credential.grantId,
  });
  expect(JSON.stringify(grant)).not.toContain("deployment-secret");
});

it("combines built-in Google scopes and keeps the following service independent", async () => {
  const { configure, request, callback, connections, exchangeCode } = await setup(true);
  const google = ["gmail", "googledrive", "googlesheets"];
  const services = [...google, "jira"].map((service) => ({ service }));
  for (const { service } of services) await configure(service, "app");
  const preview = await request("POST", batchPath + "/preview", { services, sharedGroups: [google] });
  expect(preview.status).toBe(200);
  const { planId } = await preview.json();
  const { authorizationUrl } = await (await request("POST", batchPath, { planId })).json();
  const first = await callback(authorizationUrl);
  expect(first.status).toBe(302);
  expect((await callback(first.headers.get("location")!)).status).toBe(200);
  expect(exchangeCode).toHaveBeenCalledTimes(2);
  const records = await connections();
  expect(records).toHaveLength(4);
  for (const record of records) {
    expect(record).not.toHaveProperty("grantId");
    if (record.service === "jira") expect(record).not.toHaveProperty("sharedWith");
    else expect(record.sharedWith.toSorted()).toEqual(google.filter((s) => s !== record.service).toSorted());
  }
});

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

it.each(["rejected", "different account"])("rolls back the whole group for a %s member", async (mode) => {
  const { configure, start, callback, connections, validateCredential, revokeAccessToken } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  validateCredential.mockImplementation(async (service) => {
    if (mode === "rejected" && service === "gmail") throw new Error("Validation unavailable");
    return { profile: { accountId: "user" }, metadata: { currentAccount: { sub: service } } };
  });
  const result = await callback(
    (await start([{ service: "gmail" }, { service: "googledrive" }], undefined, true)).authorizationUrl,
  );
  expect(result.status).toBe(400);
  expect(await connections()).toEqual([]);
  expect(revokeAccessToken).not.toHaveBeenCalled();
});

it("requires explicit consent, compatible clients and a fresh, single-use preview", async () => {
  const { configure, start, request, callback, exchangeCode } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  const services = [{ service: "gmail" }, { service: "googledrive" }];
  const separate = await start(services);
  expect(separate.signIns).toHaveLength(2);
  const body = { services, sharedGroups: [["gmail", "googledrive"]] };
  expect((await request("POST", batchPath, body)).status).toBe(400);
  const preview = async () => request("POST", batchPath + "/preview", body);
  const plan = await (await preview()).json();
  expect(plan.groups).toHaveLength(1);
  const confirm = () => request("POST", batchPath, { planId: plan.planId });
  const first = await confirm();
  expect(first.status).toBe(200);
  expect((await confirm()).status).toBe(400);
  const stale = await (await preview()).json();
  await configure("gmail", "new");
  expect((await request("POST", batchPath, { planId: stale.planId })).status).toBe(409);
  expect((await preview()).status).toBe(400);
  await configure("googledrive", "new");
  expect((await callback((await first.json()).authorizationUrl)).status).toBe(400);
  expect((await callback(separate.authorizationUrl)).status).toBe(400);
  expect(exchangeCode).not.toHaveBeenCalled();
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
  const { authorizationUrl } = await start([{ service: "gmail" }, { service: "googledrive" }], undefined, true);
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

it("keeps the runtime connection allowlist independent of shared consent and reconnection", async () => {
  const { app, request, configure, start, callback, connections, revokeAccessToken } = await setup();
  const services = [{ service: "gmail" }, { service: "googledrive" }];
  for (const { service } of services) await configure(service, "app");
  await callback((await start(services, undefined, true)).authorizationUrl);
  const before = await connections();
  const gmailId = before.find((row: { service: string }) => row.service === "gmail").id;
  const result = await request("POST", "/api/runtime-tokens", {
    name: "gmail only",
    allowedActions: [],
    blockedActions: [],
    allowedProxies: [],
    allowedConnections: [gmailId],
  });
  expect(result.status).toBe(200);
  const { token } = await result.json();
  const apps = async () =>
    (await (await app.request("/v1/apps", { headers: { authorization: "Bearer " + token } })).json()).data;
  const visible = await apps();
  expect(visible).toEqual([expect.objectContaining({ id: gmailId, service: "gmail", authType: "oauth2" })]);
  for (const field of ["sharedWith", "oauthAuthorizationId", "grantId"]) expect(visible[0]).not.toHaveProperty(field);
  const reconnect = await start([{ service: "gmail" }]);
  expect((await callback(reconnect.authorizationUrl)).status).toBe(200);
  expect(await apps()).toEqual(visible);
  const after = await connections();
  expect(after).toHaveLength(2);
  for (const row of after) expect(row).not.toHaveProperty("sharedWith");
  expect(revokeAccessToken).not.toHaveBeenCalled();
});

it("rejects mixed membership and claims concurrent revocation once", async () => {
  const { request, configure, start, callback, revokeAccessToken } = await setup();
  const group = ["gmail", "googledrive"];
  const services = group.map((service) => ({ service }));
  for (const service of group) await configure(service, "app");
  await callback((await start(services, undefined, true)).authorizationUrl);
  await configure("googlesheets", "app");
  expect(
    (
      await request("POST", batchPath + "/preview", {
        services: [...services, { service: "googlesheets" }],
        sharedGroups: [[...group, "googlesheets"]],
      })
    ).status,
  ).toBe(409);
  const results = await Promise.all(
    group.map(
      async (service) =>
        (await (await request("DELETE", "/api/connections/" + service, { revoke: true })).json()).revoked,
    ),
  );
  expect(results.toSorted()).toEqual(["done", "skipped"]);
  expect(revokeAccessToken).toHaveBeenCalledTimes(1);
});

it("revokes a shared grant only with its last connection", async () => {
  const { request, configure, start, callback, revokeAccessToken } = await setup();
  await configure("gmail", "app");
  await configure("googledrive", "app");
  await callback((await start([{ service: "gmail" }, { service: "googledrive" }], undefined, true)).authorizationUrl);
  const disconnect = async (service: string) =>
    (await (await request("DELETE", `/api/connections/${service}`, { revoke: true })).json()).revoked;

  expect(await disconnect("gmail")).toBe("skipped");
  expect(revokeAccessToken).not.toHaveBeenCalled();
  expect(await disconnect("googledrive")).toBe("done");
  expect(revokeAccessToken).toHaveBeenCalledTimes(1);
});

it("protects other sign-ins for the same Google subject even across different client IDs", async () => {
  const { request, configure, callback, revokeAccessToken } = await setup();
  for (const service of ["gmail", "googledrive"]) {
    await configure(service, service);
    const started = await (await request("POST", "/api/oauth/authorizations", { service })).json();
    expect(Object.keys(started)).toEqual(["authorizationUrl", "state"]);
    await callback(started.authorizationUrl);
  }
  const removed = await request("DELETE", "/api/connections/gmail", { revoke: true });
  expect((await removed.json()).revoked).toBe("skipped");
  expect(revokeAccessToken).not.toHaveBeenCalled();
  expect((await (await request("DELETE", "/api/connections/googledrive", { revoke: true })).json()).revoked).toBe(
    "done",
  );
  expect(revokeAccessToken).toHaveBeenCalledTimes(1);
});

it("restores an invalid grant in place and fences stale consent and refresh writes", async () => {
  const { database, configure, start, callback, connections, request } = await setup();
  const group = ["gmail", "googledrive", "googlesheets"];
  const services = group.map((service) => ({ service }));
  for (const service of group) await configure(service, "app");
  await callback((await start(services, "work", true)).authorizationUrl);
  const grants = database.connectionStore.grants;
  const target = (await grants.renewal(group, "work"))!;
  const binding = { ...target.members[0]!, grantId: target.id };
  const { record: token } = await new RuntimeTokenService(database.runtimeTokenStore).createToken("trigger-owner", {
    allowedActions: [],
    blockedActions: ["*"],
    allowedProxies: [],
    allowedTriggers: ["gmail.on_email"],
  });
  const subscription = await database.triggerStore.insertFlowTrigger({
    id: "test-trigger",
    mode: "webhook",
    tokenId: token.id,
    connectionId: binding.id,
    connectionRevision: binding.revision,
    providerAccountId: "user",
    service: binding.service,
    triggerId: "gmail.on_email",
    requestKey: "binding",
    config: {},
    endpointUrl: "https://callback.example/hook",
    callbackNonce: "nonce",
    callbackSecret: "callback-secret",
    checkpoint: null,
    subscription: { remoteId: "original" },
    reconcileAt: Date.now() + 3600000,
    status: "active",
  });
  expect(await grants.acquire(binding, target.revision, "refresh")).toBe(true);
  expect(await grants.finish(target.id, target.revision, "refresh", undefined, true)).toBe(true);
  expect((await connections()).map((c: { status: string }) => c.status)).toEqual(group.map(() => "reauth_required"));
  expect(
    (
      await request("POST", batchPath + "/preview", {
        services: services.slice(0, 2),
        connectionName: "work",
        sharedGroups: [group.slice(0, 2)],
      })
    ).status,
  ).toBe(409);
  const stale = await start(services, "work", true);
  const renewal = await start(services.toReversed(), "work", true);
  expect((await callback(renewal.authorizationUrl)).status).toBe(200);
  const after = (await grants.renewal(group, "work"))!;
  expect(after.id).toBe(target.id);
  expect(await database.triggerStore.getFlowTrigger(subscription.id)).toEqual(subscription);
  expect(after.members.map((m) => m.id)).toEqual(target.members.map((m) => m.id));
  for (const row of await connections())
    expect(row).toMatchObject({ status: "active", oauthAuthorizationId: renewal.signIns[0].state });
  expect((await callback(stale.authorizationUrl)).status).toBe(400);
  expect(await grants.acquire(binding, target.revision, "late")).toBe(false);
});

it("rejects a different Google subject and concurrent detachment while renewing", async () => {
  const { configure, start, callback, connections, validateCredential, request, revokeAccessToken } = await setup();
  const services = [{ service: "gmail" }, { service: "googledrive" }];
  for (const { service } of services) await configure(service, "app");
  await callback((await start(services, undefined, true)).authorizationUrl);
  const before = await connections();
  const wrong = { profile: { accountId: "different" }, metadata: { currentAccount: { sub: "different" } } };
  validateCredential.mockResolvedValueOnce(wrong).mockResolvedValueOnce(wrong);
  expect((await callback((await start(services, undefined, true)).authorizationUrl)).status).toBe(400);
  expect(await connections()).toEqual(before);
  const stale = await start(services, undefined, true);
  await callback((await start([services[0]!])).authorizationUrl);
  expect((await callback(stale.authorizationUrl)).status).toBe(400);
  expect((await (await request("DELETE", "/api/connections/gmail", { revoke: true })).json()).revoked).toBe("skipped");
  expect(revokeAccessToken).not.toHaveBeenCalled();
  expect(await connections()).toHaveLength(1);
});

it.each([true, false])("reports the failing member and committed progress (shared=%s)", async (shared) => {
  const { configure, start, callback, connections, validateCredential } = await setup();
  const names = ["gmail", "googledrive", shared ? "googlesheets" : "jira"];
  for (const service of names) await configure(service, "app");
  validateCredential.mockImplementation(async (service) => {
    if (service === "googledrive") throw new Error("validation failed");
    return { profile: { accountId: "user" }, metadata: { currentAccount: { sub: "same-user" } } };
  });
  const first = await callback(
    (
      await start(
        names.map((service) => ({ service })),
        undefined,
        shared,
      )
    ).authorizationUrl,
  );
  const response = shared ? first : await callback(first.headers.get("location")!);
  expect(response.status).toBe(400);
  expect((await response.json()).error).toMatchObject({
    code: "credential_verification_failed",
    details: {
      failedService: "googledrive",
      failedGroup: shared ? names : ["googledrive"],
      connectedServices: shared ? [] : ["gmail"],
      remainingServices: shared ? [] : ["jira"],
    },
  });
  expect(await connections()).toHaveLength(shared ? 0 : 1);
});

it.each(["detach", "delete"])("renews only the remaining Google members after Gmail leaves via %s", async (mode) => {
  const { configure, request, start, callback } = await setup(true);
  const all = ["gmail", "googledrive", "googlesheets"];
  for (const service of all) await configure(service, "app");
  const preview = async (name: string, group: string[]) => {
    const response = await request("POST", batchPath + "/preview", {
      services: group.map((service) => ({ service })),
      connectionName: name,
      sharedGroups: [group],
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const initial = await start(
    all.map((service) => ({ service })),
    "work",
    true,
  );
  expect((await callback(initial.authorizationUrl)).status).toBe(200);
  if (mode === "detach")
    expect((await callback((await start([{ service: "gmail" }], "work")).authorizationUrl)).status).toBe(200);
  else expect((await request("DELETE", "/api/connections/gmail", { connectionName: "work" })).status).toBe(200);
  const group = ["googlesheets", "googledrive"];
  const fresh = await preview("fresh", group);
  const renewal = await preview("work", group);
  expect(renewal.groups[0].requestedScopes).toEqual(fresh.groups[0].requestedScopes);
  const auth = await (await request("POST", batchPath, { planId: renewal.planId })).json();
  expect(new URL(auth.authorizationUrl).searchParams.get("scope")!.split(" ")).toEqual(fresh.groups[0].requestedScopes);
  expect((await callback(auth.authorizationUrl)).status).toBe(200);
});

it("retains each member's custom selection across partial overrides and repeated renewals", async () => {
  const { configure, start, callback } = await setup();
  for (const service of ["gmail", "googledrive", "googlesheets"]) await configure(service, "app");
  const group = [
    { service: "gmail", authorizationOptionIds: ["mail"] },
    { service: "googledrive", authorizationOptionIds: ["drive.read", "common"] },
    { service: "googlesheets", authorizationOptionIds: ["sheet.read", "common"] },
  ];
  await callback((await start(group, "work", true)).authorizationUrl);
  await callback((await start([{ service: "gmail" }], "work")).authorizationUrl);
  for (const authorizationOptionIds of [["sheet.write"], undefined]) {
    const batch = await start(
      [{ service: "googlesheets", authorizationOptionIds }, { service: "googledrive" }],
      "work",
      true,
    );
    expect(new URL(batch.authorizationUrl).searchParams.get("scope")!.split(" ").toSorted()).toEqual([
      "common",
      "drive.read",
      "openid",
      "sheet.write",
    ]);
    expect((await callback(batch.authorizationUrl)).status).toBe(200);
  }
});

it("bounds legacy renewal by both current member scopes and the prior consent", async () => {
  const { database, configure, start, callback } = await setup();
  const services = ["googledrive", "googlesheets"];
  const store = database.connectionStore;
  const profile = { accountId: "same-user", displayName: "Account", grantedScopes: [] };
  const requestedScopes = ["gmail.read", "googledrive.read", "googlesheets.read", "openid"];
  for (const service of services) await configure(service, "app");
  await store.grants.create(
    {
      authType: "oauth2",
      accessToken: "old",
      tokenType: "Bearer",
      profile,
      metadata: { oauthClientId: "app", oauthClientConfig: { clientId: "app", requestedScopes } },
    },
    await Promise.all(
      services.map(async (service) => ({
        service,
        name: "legacy",
        subject: "same-user",
        profile,
        generation: await store.getRetirementGeneration(service, "legacy"),
      })),
    ),
  );
  const batch = await start(
    services.map((service) => ({ service })),
    "legacy",
    true,
  );
  expect(new URL(batch.authorizationUrl).searchParams.get("scope")!.split(" ").toSorted()).toEqual([
    "googledrive.read",
    "googlesheets.read",
    "openid",
  ]);
  expect((await callback(batch.authorizationUrl)).status).toBe(200);
  const renewed = await store.grants.renewal(services, "legacy");
  expect(renewed?.members.map((member) => member.requestedScopes)).toEqual(
    services.map((service) => [service + ".read", "openid"]),
  );
});
