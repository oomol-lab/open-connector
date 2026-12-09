import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "cloudbrowser", displayName: "Cloudbrowser", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const browser = { id: "br_test", name: "Example workspace browser", status: "paused", browserType: "chrome" };

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("Cloudbrowser read-only inventory", () => {
  it("validates the credential with a limited list request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://cloudbrowser.tv/api/v1/browsers?limit=1");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ items: [], nextCursor: null });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/browsers" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("uses the documented pagination and minimizes inventory metadata", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const requested = new URL(url.toString());
      expect(requested.origin + requested.pathname).toBe("https://cloudbrowser.tv/api/v1/browsers");
      expect(requested.searchParams.get("cursor")).toBe("opaque+cursor=/");
      expect(requested.searchParams.get("limit")).toBe("5");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({
        items: [{ ...browser, network: { mode: "block-all", domains: [] } }],
        nextCursor: "next+cursor",
      });
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(
      executors["cloudbrowser.list_browsers"]!({ cursor: "opaque+cursor=/", limit: 5 }, context),
    ).resolves.toEqual({
      ok: true,
      output: { items: [browser], nextCursor: "next+cursor" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reads one browser without making a mutation or exposing extra metadata", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://cloudbrowser.tv/api/v1/browsers/br_test");
      expect(init?.method).toBe("GET");
      return Response.json({ ...browser, parentId: "br_parent" });
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(executors["cloudbrowser.get_browser"]!({ browserId: "br_test" }, context)).resolves.toEqual({
      ok: true,
      output: browser,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    await expect(executors["cloudbrowser.get_browser"]!({ browserId: ".." }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reads just the workspace capacity and time usage", async () => {
    const output = {
      plan: "free",
      activeBrowsers: 0,
      runningBrowsers: 0,
      concurrencyLimit: 1,
      includedSeconds: 3600,
      usedSeconds: 0,
      remainingSeconds: 3600,
    };
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://cloudbrowser.tv/api/v1/usage");
      expect(init?.method).toBe("GET");
      return Response.json({ ...output, canManageBilling: false });
    });
    await expect(executors["cloudbrowser.get_usage"]!({}, context)).resolves.toEqual({ ok: true, output });
  });

  it.each([401, 403])("handles rejected credentials in the appropriate phase (HTTP %i)", async (status) => {
    const fetcher = async () => Response.json({ error: "Authorization required" }, { status });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 400,
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(executors["cloudbrowser.list_browsers"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });
  });

  it("reports missing browsers without retrying another operation", async () => {
    const fetcher = vi.fn(async () => Response.json({ error: "Not found" }, { status: 404 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(executors["cloudbrowser.get_browser"]!({ browserId: "br_missing" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", details: { status: 404 } },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
