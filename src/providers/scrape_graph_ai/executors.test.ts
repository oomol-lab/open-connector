import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "sgai_test_123",
  values: { apiKey: "sgai_test_123" },
  metadata: {},
  profile: { accountId: "scrapegraphai-api-key", displayName: "ScrapeGraphAI API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => apiKeyCredential,
  } as unknown as ExecutionContext;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("scrape_graph_ai provider executors", () => {
  it("preserves HTTP status and non-JSON error body instead of failing with invalid JSON", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("Rate limit exceeded", {
          status: 429,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["scrape_graph_ai.get_credits"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "Rate limit exceeded",
      },
    });
  });

  it("preserves non-JSON error response body in apiKey credential validator", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("Unauthorized proxy error", {
          status: 401,
          headers: { "content-type": "text/plain" },
        }),
    );

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sgai_test_123", values: {} },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: "Unauthorized proxy error",
    });
  });

  it("maps TimeoutError to 504 instead of 502", async () => {
    const timeoutError = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const fetcher = vi.fn(async () => {
      throw timeoutError;
    });
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["scrape_graph_ai.get_credits"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "ScrapeGraphAI request timed out",
      },
    });
  });

  it("extracts structured JSON errors, falls back on empty error bodies, and rejects invalid JSON on 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { type: "rate_limited", message: "Quota exceeded" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    const structured = await executors["scrape_graph_ai.get_credits"]!({}, createContext());
    expect(structured).toMatchObject({
      ok: false,
      error: {
        message: "Quota exceeded",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );
    const empty = await executors["scrape_graph_ai.get_credits"]!({}, createContext());
    expect(empty).toMatchObject({
      ok: false,
      error: {
        message: "ScrapeGraphAI request failed with status 503",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 200, headers: { "content-type": "text/plain" } })),
    );
    const invalidOk = await executors["scrape_graph_ai.get_credits"]!({}, createContext());
    expect(invalidOk).toMatchObject({
      ok: false,
      error: {
        message: "ScrapeGraphAI returned invalid JSON",
      },
    });
  });
});
