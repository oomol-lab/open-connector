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

  it.each<[keyof typeof executors, Record<string, unknown>, unknown]>([
    ["cloudbrowser.list_browsers", {}, { items: { privateMetadata: "unprojected" }, nextCursor: null }],
    ["cloudbrowser.list_browsers", {}, { items: [[{ privateMetadata: "unprojected" }]], nextCursor: null }],
    [
      "cloudbrowser.list_browsers",
      {},
      { items: [{ ...browser, status: "unknown", privateMetadata: "unprojected" }], nextCursor: null },
    ],
    ["cloudbrowser.get_browser", { browserId: "br_test" }, [{ privateMetadata: "unprojected" }]],
    [
      "cloudbrowser.get_browser",
      { browserId: "br_test" },
      { ...browser, status: "unknown", privateMetadata: "unprojected" },
    ],
    [
      "cloudbrowser.get_browser",
      { browserId: "br_test" },
      { ...browser, browserType: "unknown", privateMetadata: "unprojected" },
    ],
    ["cloudbrowser.get_usage", {}, { privateMetadata: "unprojected" }],
    [
      "cloudbrowser.get_usage",
      {},
      {
        plan: "free",
        activeBrowsers: "0",
        runningBrowsers: 0,
        concurrencyLimit: 1,
        includedSeconds: 3600,
        usedSeconds: 0,
        remainingSeconds: 3600,
        privateMetadata: "unprojected",
      },
    ],
  ])("rejects malformed %s responses without disclosing unprojected data", async (action, input, payload) => {
    vi.stubGlobal("fetch", async () => Response.json(payload));
    const result = await executors[action]!(input, context);
    expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
    expect(JSON.stringify(result)).not.toContain("unprojected");
    expect(JSON.stringify(result)).not.toContain("privateMetadata");
  });

  it("normalizes a documented absent continuation cursor to null in list and credential validation", async () => {
    const fetcher = async () => Response.json({ items: [] });
    vi.stubGlobal("fetch", fetcher);
    await expect(executors["cloudbrowser.list_browsers"]!({}, context)).resolves.toEqual({
      ok: true,
      output: { items: [], nextCursor: null },
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/browsers" },
    });
  });

  it.each(["", "   ", 123, {}])("rejects malformed continuation cursor %j", async (nextCursor) => {
    vi.stubGlobal("fetch", async () => Response.json({ items: [], nextCursor }));
    await expect(executors["cloudbrowser.list_browsers"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("retains the upstream pacing hint without forwarding the error body", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ privateMetadata: "unprojected" }, { status: 429, headers: { "Retry-After": "17" } }),
    );
    const result = await executors["cloudbrowser.list_browsers"]!({}, context);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { status: 429, details: { retryAfterSeconds: 17 } } },
    });
    expect(JSON.stringify(result)).not.toContain("unprojected");
  });

  it("keeps credential-error classification even if discarding the response body fails", async () => {
    const stream = new ReadableStream({
      cancel() {
        throw new Error("cancel failure");
      },
    });
    vi.stubGlobal("fetch", async () => new Response(stream, { status: 401 }));
    await expect(executors["cloudbrowser.list_browsers"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });
  });

  it("bounds metadata responses before parsing or projection", async () => {
    let chunks = 0;
    const cancel = vi.fn();
    const body = new ReadableStream({
      pull(controller) {
        if (++chunks > 100) controller.close();
        else controller.enqueue(new Uint8Array(64 * 1024).fill(32));
      },
      cancel,
    });
    vi.stubGlobal("fetch", async () => new Response(body, { status: 200 }));
    await expect(executors["cloudbrowser.get_usage"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { details: { status: 413 } },
    });
    expect(chunks).toBeLessThan(100);
    expect(cancel).toHaveBeenCalledOnce();
  });
});
