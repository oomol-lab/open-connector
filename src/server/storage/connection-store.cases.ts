import type { RuntimeDatabase } from "./runtime-database.ts";

import { expect, it, vi } from "vitest";
import { ConnectionError } from "../../connection-error.ts";
import { CredentialResolver } from "../../credential-resolver.ts";

const credential = {
  authType: "api_key" as const,
  apiKey: "original-token",
  values: {},
  profile: { accountId: "account", displayName: "Account", grantedScopes: [] },
  metadata: {},
};

export function connectionStoreTests(getDatabase: () => RuntimeDatabase): void {
  it("promotes legacy clients atomically and protects referenced credentials during secret rotation", async () => {
    const { providerClients, oauthClientConfigStore, connectionStore } = getDatabase();
    const clients = providerClients!;
    const source = {
      service: "gmail",
      clientId: "abc",
      clientSecret: "first",
      extra: {},
      secretExtra: {},
      requestedScopes: ["gmail.read"],
    };
    await oauthClientConfigStore.set(source);
    const target = { ...source, service: "googledrive", clientSecret: "", requestedScopes: ["drive.read"] };
    const application = {
      id: crypto.randomUUID(),
      family: "google" as const,
      name: "Test client",
      clientId: source.clientId,
      clientSecret: source.clientSecret,
      revision: "",
    };
    await clients.bind(target, application, source);
    await expect(clients.bind(target, { ...application, id: crypto.randomUUID() }, source)).rejects.toMatchObject({
      code: "connection_changed",
    });
    const entries = await clients.list();
    expect(entries).toHaveLength(1);
    const client = entries[0]!;
    for (const config of [source, target]) {
      expect(await oauthClientConfigStore.get(config.service)).toMatchObject({
        ...config,
        clientSecret: "",
        clientRef: client.id,
      });
    }
    await clients.bind({ ...target, clientSecret: "second" }, client);
    await expect(clients.bind({ ...target, clientSecret: "stale" }, client)).rejects.toMatchObject({
      code: "connection_changed",
    });
    expect((await clients.list())[0]!.clientSecret).toBe("second");
    await expect(clients.delete(client.id)).rejects.toMatchObject({ code: "connection_changed" });
    await connectionStore.set("gmail", "one", {
      authType: "oauth2",
      accessToken: "token",
      tokenType: "Bearer",
      profile: credential.profile,
      metadata: { oauthClientConfig: { clientRef: client.id } },
    });
    await oauthClientConfigStore.delete(source.service);
    await oauthClientConfigStore.delete(target.service);
    await expect(clients.delete(client.id)).rejects.toMatchObject({ code: "connection_changed" });
    await connectionStore.delete("gmail", "one");
    await clients.delete(client.id);
    expect(await clients.list()).toEqual([]);
  });

  async function shared() {
    const store = getDatabase().connectionStore;
    const grants = store.grants!;
    const members = await Promise.all(
      ["gmail", "googledrive"].map(async (service) => ({
        service,
        name: "shared",
        generation: await store.getRetirementGeneration(service, "shared"),
        subject: "sub",
        profile: { ...credential.profile, displayName: service },
      })),
    );
    const token = {
      authType: "oauth2" as const,
      accessToken: "expired",
      tokenType: "Bearer",
      refreshToken: "secret",
      expiresAt: new Date(0).toISOString(),
      profile: { ...credential.profile, accountId: "sub" },
      metadata: { oauthClientId: "original" },
    };
    const ids = await grants.create(token, members);
    const rows = await Promise.all(
      ids.map(async (id) => {
        const row = await store.getById(id);
        if (!row || row.source === "saas" || row.credential.authType !== "oauth_grant")
          throw new Error("Grant reference missing");
        expect(row.credential).not.toHaveProperty("accessToken");
        expect(row.credential).not.toHaveProperty("refreshToken");
        return { ...row, grantId: row.credential.grantId };
      }),
    );
    expect(rows[0]!.grantId).toBe(rows[1]!.grantId);
    return { store, grants, token, members, first: rows[0]!, last: rows[1]! };
  }

  it("checks revocation candidates without returning another scope's credentials", async () => {
    const { store } = await shared();
    const google = ["gmail", "googledrive"];
    expect(await store.revocationCandidates!(google, { scope: undefined })).toHaveLength(2);
    await store.set("gmail", "other", credential, "other");
    expect(await store.revocationCandidates!(google, { scope: undefined })).toBeUndefined();
    expect(await store.revocationCandidates!(google)).toHaveLength(3);
  });

  it("renews the exact grant once and refuses stale or leased writes", async () => {
    const { grants, token, members, first, last, store } = await shared();
    const target = (await grants.renewal(["gmail", "googledrive"], "shared"))!;
    const next = { ...token, accessToken: "renewed", metadata: { ...token.metadata, oauthAuthorizationId: "new" } };
    expect(await grants.acquire(first, target.revision, "refresh")).toBe(true);
    await expect(grants.renew(next, members, target)).rejects.toMatchObject({ code: "connection_changed" });
    expect(await grants.finish(target.id, target.revision, "refresh")).toBe(true);
    expect(await grants.renew(next, members, target)).toEqual([first.id, last.id]);
    await expect(grants.renew(token, members, target)).rejects.toMatchObject({ code: "connection_changed" });
    for (const { id } of [first, last]) {
      const row = await store.getById(id);
      expect(row?.credential).toMatchObject({ grantId: target.id, metadata: { oauthAuthorizationId: "new" } });
      expect((await grants.read({ id, revision: row!.revision, grantId: target.id })).credential.accessToken).toBe(
        "renewed",
      );
    }
  });

  it("marks the entire expired grant for reauthorization when no refresh token remains", async () => {
    const { store, grants, first, last, token } = await shared();
    const { revision } = await grants.read(first);
    expect(await grants.acquire(first, revision, "rotate")).toBe(true);
    expect(await grants.finish(first.grantId, revision, "rotate", { ...token, refreshToken: undefined })).toBe(true);
    await expect(new CredentialResolver({ store }).resolve(first)).rejects.toMatchObject({
      code: "oauth_reauth_required",
    });
    for (const row of [first, last])
      expect((await store.getById(row.id))?.credential).toMatchObject({ metadata: { oauthReauthRequired: true } });
  });

  it("shares one refresh across resolvers and returns each member's own profile", async () => {
    const { store, first, last, token } = await shared();
    const refresh = vi.fn(async () => ({
      ...token,
      accessToken: "fresh",
      refreshToken: "rotated",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    }));
    const options = { store, oauthCredentials: { refresh } };
    const resolvers = [new CredentialResolver(options), new CredentialResolver(options)];
    await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const row = index % 2 ? first : last;
        expect(await resolvers[index % 2]!.resolve(row)).toMatchObject({
          accessToken: "fresh",
          profile: { displayName: row.service },
        });
      }),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    await store.set(first.service, "shared", credential);
    await expect(resolvers[0]!.resolve(first)).rejects.toMatchObject({ code: "connection_changed" });
    await expect(resolvers[0]!.resolve(last)).resolves.toMatchObject({ refreshToken: "rotated" });
  });

  it("uses a short-lived refreshed token without refreshing in a loop", async () => {
    const { store, first, token } = await shared();
    const refresh = vi.fn(async () => ({
      ...token,
      accessToken: "short",
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    }));
    const resolver = new CredentialResolver({ store, oauthCredentials: { refresh } });
    await expect(resolver.resolve(first)).resolves.toMatchObject({ accessToken: "short" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("fences late refreshes and allows only the last member to revoke", async () => {
    const { store, first, last, grants, token } = await shared();
    const { revision } = await grants.read(first);
    expect(await grants.acquire(first, revision, "worker")).toBe(true);
    await store.delete(first.service, "shared", first, "first");
    expect(await grants.revoking(first.grantId, "first")).toBeUndefined();
    await expect(store.delete(last.service, "shared", last, "last")).rejects.toMatchObject({
      code: "connection_changed",
    });
    expect(await grants.finish(first.grantId, revision, "other", token)).toBe(false);
    expect(await grants.finish(first.grantId, revision, "worker", token)).toBe(true);
    await store.delete(last.service, "shared", last, "last");
    expect(await grants.revoking(first.grantId, "last")).toEqual(token);
    await grants.revoked(first.grantId, "last", true);
    expect(await grants.revoking(first.grantId, "last")).toBeUndefined();
    await grants.cleanup();
  });

  it("rejects all members when a name changed before publication", async () => {
    const { store, grants, members, token } = await shared();
    await store.delete("gmail", "shared");
    await store.delete("googledrive", "shared");
    await expect(grants.create(token, members)).rejects.toMatchObject({ code: "connection_changed" });
    expect(await store.get("gmail", "shared")).toBeUndefined();
    expect(await store.get("googledrive", "shared")).toBeUndefined();
  });

  it("marks the entire grant only for a confirmed authorization failure", async () => {
    const { store, first, last } = await shared();
    const refresh = vi
      .fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValue(new ConnectionError("oauth_reauth_required", "invalid"));
    const resolver = new CredentialResolver({ store, oauthCredentials: { refresh } });
    await expect(resolver.resolve(first)).rejects.toThrow("timeout");
    await expect(resolver.resolve(last)).rejects.toThrow("invalid");
    await expect(resolver.resolve(first)).rejects.toMatchObject({ code: "oauth_reauth_required" });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it.each(["updated", "recreated", "missing"])(
    "rejects conditional deletion of a %s connection without retiring pending authorization",
    async (mode) => {
      const database = getDatabase();
      const store = database.connectionStore;
      const selected = await store.set("example", "work", credential);
      if (mode !== "updated") await store.delete("example", "work");
      const replacement =
        mode === "missing"
          ? undefined
          : await store.set("example", "work", { ...credential, apiKey: "replacement-token" });
      const generation = await store.getRetirementGeneration("example", "work");
      const state = {
        service: "example",
        connectionName: "work",
        retirementGeneration: generation,
        state: "pending-authorization",
        createdAt: new Date().toISOString(),
      };
      await database.oauthStateStore.set(state);

      await expect(store.delete("example", "work", selected)).rejects.toMatchObject({
        code: "connection_changed",
      });
      await expect(store.get("example", "work")).resolves.toEqual(replacement);
      await expect(store.getRetirementGeneration("example", "work")).resolves.toBe(generation);
      await expect(database.oauthStateStore.take(state.state)).resolves.toMatchObject(state);
    },
  );

  it("conditionally deletes the selected revision and retires its pending authorization", async () => {
    const database = getDatabase();
    const store = database.connectionStore;
    const selected = await store.set("example", "work", credential);
    const other = await store.set("example", "other", credential);
    const generation = await store.getRetirementGeneration("example", "work");
    await database.oauthStateStore.set({
      service: "example",
      connectionName: "work",
      retirementGeneration: generation,
      state: "pending-authorization",
      createdAt: new Date().toISOString(),
    });

    await store.delete("example", "work", selected);
    await expect(store.get("example", "work")).resolves.toBeUndefined();
    await expect(store.get("example", "other")).resolves.toEqual(other);
    expect(await store.getRetirementGeneration("example", "work")).not.toBe(generation);
    await expect(database.oauthStateStore.take("pending-authorization")).resolves.toBeUndefined();
  });

  it("stores a scope with a connection and confines lookups to it", async () => {
    const store = getDatabase().connectionStore;
    const a = await store.set("example", "tenant-a-app", credential, "tenant-a");
    const b = await store.set("example", "tenant-b-app", credential, "tenant-b");
    const unscoped = await store.set("example", "plain", credential);

    expect(a.scope).toBe("tenant-a");
    expect(unscoped.scope).toBeUndefined();
    await expect(store.getById(b.id)).resolves.toMatchObject({ scope: "tenant-b" });
    expect((await store.list({ scope: "tenant-a" })).map((connection) => connection.id)).toEqual([a.id]);
    expect((await store.list()).map((connection) => connection.id).sort()).toEqual([a.id, b.id, unscoped.id].sort());
    expect((await store.list({ scope: undefined })).map((connection) => connection.id)).toEqual([unscoped.id]);
    // A lookup confined to a scope never reads another scope's row.
    await expect(store.getById(b.id, { scope: "tenant-a" })).resolves.toBeUndefined();
    await expect(store.get("example", "tenant-b-app", { scope: "tenant-a" })).resolves.toBeUndefined();
    await expect(store.get("example", "tenant-a-app", { scope: undefined })).resolves.toBeUndefined();
    await expect(store.getById(unscoped.id, { scope: undefined })).resolves.toMatchObject({ id: unscoped.id });
    // The scope is checked inside the write, so no other scope (or an unscoped write) can take the name over.
    await expect(store.set("example", "tenant-a-app", credential, "tenant-b")).rejects.toMatchObject({
      code: "connection_scope_conflict",
    });
    await expect(store.set("example", "tenant-a-app", credential)).rejects.toMatchObject({
      code: "connection_scope_conflict",
    });
    await expect(store.set("example", "plain", credential, "tenant-a")).rejects.toMatchObject({
      code: "connection_scope_conflict",
    });
    // Updating the credential keeps the scope.
    const replaced = await store.set("example", "tenant-a-app", { ...credential, apiKey: "rotated" }, "tenant-a");
    expect(replaced.scope).toBe("tenant-a");
  });

  it("persists a runtime token's scope and allowConnect flag", async () => {
    const store = getDatabase().runtimeTokenStore;
    const base = {
      name: "tenant",
      allowedActions: [],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: [],
      allowedTriggers: [],
      createdAt: new Date().toISOString(),
    };
    await store.add({ ...base, id: "token-connect", tokenHash: "hash-connect", scope: "tenant-a", allowConnect: true });
    await store.add({ ...base, id: "token-plain", tokenHash: "hash-plain", scope: "tenant-a" });
    await store.add({ ...base, id: "token-open", tokenHash: "hash-open" });

    await expect(store.findByHash("hash-connect")).resolves.toMatchObject({ scope: "tenant-a", allowConnect: true });
    const plain = await store.findById("token-plain");
    expect(plain?.scope).toBe("tenant-a");
    expect(plain?.allowConnect).toBeUndefined();
    const open = await store.findById("token-open");
    expect(open?.scope).toBeUndefined();
    expect(open?.allowConnect).toBeUndefined();
  });
}
