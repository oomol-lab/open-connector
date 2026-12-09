import type {
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
  ProviderProxyExecutor,
  ResolvedCredential,
} from "../core/types.ts";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { executorModules } from "./registry.generated.ts";

const hasProvider = Boolean(executorModules.cloudbrowser);

let executors: ProviderExecutors;
let credentialValidators: CredentialValidators;
let proxy: ProviderProxyExecutor;

beforeAll(async () => {
  if (!hasProvider) return;

  const module = await import("./cloudbrowser/executors.ts");
  executors = module.executors;
  credentialValidators = module.credentialValidators;
  proxy = module.proxy;
});

describe("Cloudbrowser provider", () => {
  it("registers the read-only browser inventory and usage actions", async () => {
    expect(executorModules.cloudbrowser, "Cloudbrowser provider is missing from the registry").toBeDefined();

    const { provider } = await import("./cloudbrowser/definition.ts");
    expect(provider.service).toBe("cloudbrowser");
    expect(provider.categories).toEqual(["Developer Tools"]);
    expect(provider.authTypes).toEqual(["api_key"]);
    expect(provider.actions.map((action) => action.name)).toEqual(["list_browsers", "get_browser", "get_usage"]);
    expect(provider.actions.map((action) => action.operationType)).toEqual(["read", "read", "read"]);
  });
});

function contextWithKey(apiKey = "cb_test_token"): ExecutionContext {
  const credential: ResolvedCredential = {
    authType: "api_key",
    apiKey,
    values: { apiKey },
    profile: { accountId: "cloudbrowser:api_token", displayName: "Cloudbrowser API Token", grantedScopes: [] },
    metadata: {},
  };
  return { getCredential: async () => credential };
}

function requestFrom(input: RequestInfo | URL, init?: RequestInit): Request {
  return input instanceof Request ? input : new Request(input, init);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.skipIf(!hasProvider)("Cloudbrowser browser inventory", () => {
  it("lists browsers with the opaque cursor and limit, and keeps the output narrow", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestFrom(input, init);
      expect(request.method).toBe("GET");
      expect(request.url).toBe("https://cloudbrowser.tv/api/v1/browsers?cursor=next-page&limit=5");
      expect(request.headers.get("authorization")).toBe("Bearer cb_test_token");
      expect(request.headers.get("accept")).toBe("application/json");
      return Response.json({
        items: [
          {
            id: "br_1",
            name: "Research",
            status: "paused",
            browserType: "chrome",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
            parentId: null,
            runtimeGeneration: 3,
            error: null,
            pauseReason: "idle",
            preferences: { locale: "en-US" },
            location: { mode: "direct", country: null, status: "applied" },
          },
        ],
        nextCursor: "next-page-2",
      });
    });
    vi.stubGlobal("fetch", fetch);

    const result = await executors["cloudbrowser.list_browsers"]!({ cursor: "next-page", limit: 5 }, contextWithKey());

    expect(result).toMatchObject({
      ok: true,
      output: {
        items: [
          {
            id: "br_1",
            name: "Research",
            status: "paused",
            browserType: "chrome",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
            parentId: null,
            runtimeGeneration: 3,
            error: null,
            pauseReason: "idle",
          },
        ],
        nextCursor: "next-page-2",
      },
    });
    expect(JSON.stringify(result)).not.toContain("preferences");
    expect(JSON.stringify(result)).not.toContain("location");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reads one browser by identifier, encoding the path segment", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(requestFrom(input, init).url).toBe("https://cloudbrowser.tv/api/v1/browsers/br%2Fwith%20space");
        return Response.json({ id: "br/with space", name: "Shared", status: "running" });
      }),
    );

    const result = await executors["cloudbrowser.get_browser"]!({ browserId: "br/with space" }, contextWithKey());

    expect(result).toMatchObject({
      ok: true,
      output: { browser: { id: "br/with space", name: "Shared", status: "running" } },
    });
  });

  it("reports a missing browser as invalid input while preserving the upstream 404 status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "BROWSER_NOT_FOUND", message: "browser not found" }, { status: 404 })),
    );

    const result = await executors["cloudbrowser.get_browser"]!({ browserId: "br_missing" }, contextWithKey());

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "browser not found", details: { status: 404 } },
    });
  });
});

describe.skipIf(!hasProvider)("Cloudbrowser usage", () => {
  it("reads the plan, concurrency, and time usage without unrelated billing fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = requestFrom(input, init);
        expect(request.url).toBe("https://cloudbrowser.tv/api/v1/usage");
        expect(request.headers.get("authorization")).toBe("Bearer cb_test_token");
        return Response.json({
          plan: "basic",
          runningBrowsers: 2,
          activeBrowsers: 1,
          concurrencyLimit: 4,
          includedSeconds: 36000,
          usedSeconds: 1200,
          remainingSeconds: 34800,
          promotionalCredit: { grantedSeconds: 600 },
          subscriptionStatus: "active",
        });
      }),
    );

    const result = await executors["cloudbrowser.get_usage"]!({}, contextWithKey());

    expect(result).toMatchObject({
      ok: true,
      output: {
        plan: "basic",
        runningBrowsers: 2,
        activeBrowsers: 1,
        concurrencyLimit: 4,
        includedSeconds: 36000,
        usedSeconds: 1200,
        remainingSeconds: 34800,
      },
    });
    expect(JSON.stringify(result)).not.toContain("promotionalCredit");
    expect(JSON.stringify(result)).not.toContain("subscriptionStatus");
  });

  it("turns an execute-phase authorization failure into a reconnect signal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ code: "UNAUTHORIZED", message: "invalid token" }, { status: 401 })),
    );

    const result = await executors["cloudbrowser.get_usage"]!({}, contextWithKey());

    expect(result).toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "invalid token" },
    });
  });
});

describe.skipIf(!hasProvider)("Cloudbrowser credential validation and proxy", () => {
  it("validates the token with a read-only limit-1 browser list", async () => {
    const result = await credentialValidators.apiKey!(
      { apiKey: "cb_test_token", values: { apiKey: "cb_test_token" } },
      {
        fetcher: async (input, init) => {
          const request = requestFrom(input, init);
          expect(request.url).toBe("https://cloudbrowser.tv/api/v1/browsers?limit=1");
          expect(request.headers.get("authorization")).toBe("Bearer cb_test_token");
          return Response.json({ items: [], nextCursor: null });
        },
      },
    );

    expect(result).toMatchObject({
      profile: { accountId: "cloudbrowser:api_token", displayName: "Cloudbrowser API Token" },
      metadata: {
        apiBaseUrl: "https://cloudbrowser.tv/api/v1",
        validationEndpoint: "/api/v1/browsers?limit=1",
      },
    });
  });

  it("reports a rejected token during validation as invalid input", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "cb_bad_token", values: { apiKey: "cb_bad_token" } },
        {
          fetcher: async () => Response.json({ code: "UNAUTHORIZED", message: "invalid token" }, { status: 401 }),
        },
      ),
    ).rejects.toMatchObject({ status: 400, message: "invalid token" });
  });

  it("forwards proxy requests to the fixed origin with the bearer token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = requestFrom(input, init);
        expect(request.url).toBe("https://cloudbrowser.tv/api/v1/browsers?limit=1");
        expect(request.headers.get("authorization")).toBe("Bearer cb_test_token");
        return Response.json({ items: [], nextCursor: null });
      }),
    );

    const result = await proxy!(
      { method: "GET", endpoint: "/api/v1/browsers", query: { limit: "1" } },
      contextWithKey(),
    );

    expect(result).toMatchObject({
      ok: true,
      response: { status: 200, data: { items: [], nextCursor: null } },
    });
  });
});
