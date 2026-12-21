import type { ResolvedCredential } from "../../core/types.ts";

import { jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

function buildCredential(values: Record<string, string>, metadata: Record<string, unknown> = {}): ResolvedCredential {
  return {
    authType: "api_key",
    apiKey: "sk-workspace",
    values: {
      baseUrl: "https://weknora.example.com",
      ...values,
    },
    metadata,
    profile: { accountId: "workspace", displayName: "Workspace", grantedScopes: [] },
  };
}

describe("WeKnora external user principal auth", () => {
  beforeEach(() => {
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setDefaultGuardedFetchDnsLookup(null);
  });

  it.each(["ext-user-42", "用户é"])("sends direct user %s as UTF-8", async (externalUserId) => {
    const headerValue = String.fromCharCode(...new TextEncoder().encode(externalUserId));
    let validationHeaders: Headers | undefined;
    const validateFetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (validationHeaders) {
        const headers = new Headers(init?.headers);
        expect(headers.get("x-external-user-id")).toHaveLength(129);
        return Response.json({ error: "Unauthorized: invalid external user id" }, { status: 401 });
      }
      validationHeaders = new Headers(init?.headers);
      return Response.json({
        success: true,
        data: { tenant: { id: 7, name: "Engineering" }, user: { id: "u-1", username: "owner" } },
      });
    });

    const validation = await credentialValidators.apiKey!(
      {
        apiKey: "sk-workspace",
        values: {
          baseUrl: "https://weknora.example.com",
          externalUserId: `  ${externalUserId}  `,
        },
      },
      { fetcher: validateFetcher as unknown as typeof fetch },
    );

    expect(validationHeaders?.get("x-api-key")).toBe("sk-workspace");
    expect(validationHeaders?.get("x-external-user-id")).toBe(headerValue);
    expect(validationHeaders?.get("x-external-user-token")).toBeNull();
    expect(validationHeaders?.get("x-tenant-id")).toBeNull();
    expect(validation).toMatchObject({
      profile: {
        accountId: `weknora:weknora.example.com:tenant:7:user:${externalUserId}`,
        displayName: `Engineering (${externalUserId})`,
      },
      metadata: {
        externalUserId,
        externalUserAuthMode: "direct",
      },
    });

    let actionHeaders: Headers | undefined;
    const actionFetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      actionHeaders = new Headers(init?.headers);
      return Response.json({ success: true, data: [] });
    });
    vi.stubGlobal("fetch", actionFetcher);

    const credential = buildCredential({ externalUserId }, { resolvedTenantId: "7" });
    const actionResult = await executors["weknora.list_knowledge_bases"]!(
      {},
      { getCredential: async () => credential },
    );

    expect(actionResult.ok).toBe(true);
    expect(actionHeaders?.get("x-external-user-id")).toBe(headerValue);
    expect(actionHeaders?.get("x-external-user-token")).toBeNull();
    expect(actionHeaders?.get("x-tenant-id")).toBeNull();

    let proxyHeaders: Headers | undefined;
    const proxyFetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      proxyHeaders = new Headers(init?.headers);
      return Response.json({ success: true, data: [] });
    });
    vi.stubGlobal("fetch", proxyFetcher);

    const proxyResult = await proxy(
      {
        method: "GET",
        endpoint: "/knowledge-bases",
        headers: {
          "x-external-user-token": "spoofed-token",
          "x-external-user-id": "spoofed-user",
        },
      },
      { getCredential: async () => credential },
    );

    expect(proxyResult.ok).toBe(true);
    expect(proxyHeaders?.get("x-external-user-id")).toBe(headerValue);
    expect(proxyHeaders?.get("x-external-user-token")).toBeNull();
  });

  it("strips caller-supplied principal headers on workspace-only connections", async () => {
    let headers: Headers | undefined;
    vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
      headers = new Headers(init?.headers);
      return Response.json({ success: true, data: [] });
    });
    const result = await proxy(
      {
        method: "GET",
        endpoint: "/knowledge-bases",
        headers: { "X-External-User-ID": "spoofed-user", "X-External-User-Token": "spoofed-token" },
      },
      { getCredential: async () => buildCredential({}) },
    );

    expect(result.ok).toBe(true);
    expect(headers?.get("x-external-user-id")).toBeNull();
    expect(headers?.get("x-external-user-token")).toBeNull();
  });

  it("mints a short-lived HS256 JWT in X-External-User-Token for signed_token mode", async () => {
    const hmacSecret = "super-secret-hmac-key";
    let validationHeaders: Headers | undefined;
    const validateFetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      if (validationHeaders) {
        const headers = new Headers(init?.headers);
        expect(headers.get("x-external-user-token")).toBeNull();
        return Response.json({ error: "Unauthorized: invalid external user token" }, { status: 401 });
      }
      validationHeaders = new Headers(init?.headers);
      return Response.json({
        success: true,
        data: { tenant: { id: 42, name: "Finance" } },
      });
    });

    const validation = await credentialValidators.apiKey!(
      {
        apiKey: "sk-workspace",
        values: {
          baseUrl: "https://weknora.example.com",
          tenantId: "42",
          externalUserId: "用户@corp",
          externalUserHmacSecret: hmacSecret,
        },
      },
      { fetcher: validateFetcher as unknown as typeof fetch },
    );

    const validationToken = validationHeaders?.get("x-external-user-token");
    expect(validationToken).toBeTruthy();
    expect(validationHeaders?.get("x-external-user-id")).toBeNull();
    expect(validationHeaders?.get("x-tenant-id")).toBe("42");

    const verified = await jwtVerify(validationToken!, new TextEncoder().encode(hmacSecret), {
      algorithms: ["HS256"],
      audience: "weknora",
    });
    expect(verified.protectedHeader).toEqual({ alg: "HS256", typ: "JWT" });
    expect(verified.payload.sub).toBe("用户@corp");
    expect(verified.payload.tenant_id).toBe(42);
    expect(typeof verified.payload.iat).toBe("number");
    expect(typeof verified.payload.exp).toBe("number");
    expect(verified.payload.exp! - verified.payload.iat!).toBe(300);

    expect(validation).toMatchObject({
      metadata: {
        externalUserId: "用户@corp",
        externalUserAuthMode: "signed_token",
      },
    });
    expect(validation && validation.metadata).not.toHaveProperty("externalUserHmacSecret");

    let proxyHeaders: Headers | undefined;
    const proxyFetcher = vi.fn(async (_input: unknown, init?: RequestInit) => {
      proxyHeaders = new Headers(init?.headers);
      return Response.json({ success: true, data: [] });
    });
    vi.stubGlobal("fetch", proxyFetcher);

    const credential = buildCredential({
      tenantId: "42",
      externalUserId: "用户@corp",
      externalUserHmacSecret: hmacSecret,
    });
    const proxyResult = await proxy(
      {
        method: "GET",
        endpoint: "/knowledge-bases",
        headers: { "x-external-user-id": "spoofed-user" },
      },
      { getCredential: async () => credential },
    );

    expect(proxyResult.ok).toBe(true);
    expect(proxyHeaders?.get("x-external-user-id")).toBeNull();
    const proxyToken = proxyHeaders?.get("x-external-user-token");
    expect(proxyToken).toBeTruthy();
    const verifiedProxy = await jwtVerify(proxyToken!, new TextEncoder().encode(hmacSecret), {
      algorithms: ["HS256"],
      audience: "weknora",
    });
    expect(verifiedProxy.payload.sub).toBe("用户@corp");
    expect(verifiedProxy.payload.tenant_id).toBe(42);
  });

  it("rejects a workspace that ignores external identities", async () => {
    const fetcher = vi.fn(async () => Response.json({ success: true, data: { tenant: { id: 7 } } }));
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sk-workspace", values: { baseUrl: "https://weknora.example.com", externalUserId: "user" } },
        { fetcher },
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("ignored") });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects invalid externalUserId values and incomplete signed_token configuration", async () => {
    const fetcher = vi.fn();

    await expect(
      credentialValidators.apiKey!(
        {
          apiKey: "sk-workspace",
          values: {
            baseUrl: "https://weknora.example.com",
            externalUserId: "用户".repeat(22), // 132 UTF-8 bytes > 128
          },
        },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("128 bytes") });

    await expect(
      credentialValidators.apiKey!(
        {
          apiKey: "sk-workspace",
          values: {
            baseUrl: "https://weknora.example.com",
            externalUserId: "bad\nuser",
          },
        },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("control characters") });

    await expect(
      credentialValidators.apiKey!(
        {
          apiKey: "sk-workspace",
          values: {
            baseUrl: "https://weknora.example.com",
            tenantId: "42",
            externalUserHmacSecret: "secret-only",
          },
        },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("externalUserId is required") });

    await expect(
      credentialValidators.apiKey!(
        {
          apiKey: "sk-workspace",
          values: {
            baseUrl: "https://weknora.example.com",
            externalUserId: "alice",
            externalUserHmacSecret: "secret-without-tenant",
          },
        },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("tenantId is required") });

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("strips external user headers on cross-origin proxy redirects", async () => {
    const seenHeaders: Headers[] = [];
    const fetcher = vi.fn(async (input: unknown, init?: RequestInit) => {
      seenHeaders.push(new Headers(init?.headers));
      const url = String(input);
      if (url.startsWith("https://weknora.example.com/")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://other.example.net/redirected" },
        });
      }
      return Response.json({ success: true, data: {} });
    });
    vi.stubGlobal("fetch", fetcher);

    const credential = buildCredential({
      tenantId: "42",
      externalUserId: "用户@corp",
      externalUserHmacSecret: "super-secret-hmac-key",
    });
    const result = await proxy(
      { method: "GET", endpoint: "/knowledge-bases" },
      { getCredential: async () => credential },
    );

    expect(result.ok).toBe(true);
    expect(seenHeaders).toHaveLength(2);
    expect(seenHeaders[0]?.get("x-external-user-token")).toBeTruthy();
    expect(seenHeaders[1]?.get("x-api-key")).toBeNull();
    expect(seenHeaders[1]?.get("x-external-user-token")).toBeNull();
    expect(seenHeaders[1]?.get("x-external-user-id")).toBeNull();
  });
});
