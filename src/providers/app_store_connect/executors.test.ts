import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors, proxy } from "./executors.ts";

const keyId = "2X9R4HXF34";
const issuerId = "57246542-96fe-1a63-e053-0824d011072a";

let values: Record<string, string>;
let context: ExecutionContext;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  values = { keyId, issuerId, privateKey: await exportPKCS8(privateKey) };
  const credential: ResolvedCredential = {
    authType: "custom_credential",
    values,
    profile: { accountId: issuerId, displayName: `App Store Connect key ${keyId}`, grantedScopes: [] },
    metadata: {},
  };
  context = { getCredential: async () => credential };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("App Store Connect error mapping", () => {
  it.each([401, 403])("reports an upstream %i as an authorization failure while executing", async (status) => {
    vi.stubGlobal("fetch", async () => new Response("", { status }));

    const result = await executors["app_store_connect.list_apps"]!({}, context);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "authorization_failed",
        message: `App Store Connect request failed with HTTP ${status}`,
        details: { status },
      },
    });
  });
});

describe("App Store Connect credential validation", () => {
  it("accepts a key that can list apps", async () => {
    const result = await credentialValidators.customCredential!(
      { values },
      { fetcher: async () => Response.json({ data: [], links: { self: "https://api.appstoreconnect.apple.com" } }) },
    );

    expect(result).toMatchObject({
      profile: { accountId: issuerId, displayName: `App Store Connect key ${keyId}` },
      metadata: { keyId, issuerId, keyKind: "team" },
    });
  });

  it("labels a key without an issuer as an individual key", async () => {
    const result = await credentialValidators.customCredential!(
      { values: { keyId, privateKey: values.privateKey! } },
      { fetcher: async () => Response.json({ data: [], links: { self: "https://api.appstoreconnect.apple.com" } }) },
    );

    expect(result).toMatchObject({
      profile: { accountId: keyId },
      metadata: { keyKind: "individual", issuerId: null },
    });
  });
});

describe("App Store Connect proxy", () => {
  it("signs the forwarded request", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ data: [] }));
    vi.stubGlobal("fetch", fetcher);

    const result = await proxy({ method: "GET", endpoint: "/v1/apps", query: { limit: "1" } }, context);

    expect(result.ok).toBe(true);
    const [input, init] = fetcher.mock.calls[0]!;
    const request = new Request(input, init);
    expect(request.url).toBe("https://api.appstoreconnect.apple.com/v1/apps?limit=1");
    expect(request.headers.get("authorization")?.startsWith("Bearer ")).toBe(true);
  });

  it.each(["/v1/../../etc/passwd", "/v1\\apps"])("rejects %s before signing a token", async (endpoint) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const result = await proxy({ method: "GET", endpoint }, context);

    expect(result).toMatchObject({
      ok: false,
      error: { message: "endpoint must not contain path traversal segments" },
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
