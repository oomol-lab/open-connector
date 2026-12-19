import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "mistral_test_123",
  values: { apiKey: "mistral_test_123" },
  metadata: {},
  profile: { accountId: "acct_123", displayName: "Mistral AI API Key", grantedScopes: [] },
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

describe("mistral_ai provider executors", () => {
  it("preserves non-JSON error response bodies instead of failing on a consumed stream", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("502 Bad Gateway from upstream proxy", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["mistral_ai.list_models"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "502 Bad Gateway from upstream proxy",
      },
    });
  });

  it("preserves non-JSON error response bodies in apiKey credential validator", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("upstream gateway timeout", {
          status: 504,
          headers: { "content-type": "text/plain" },
        }),
    );

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "mistral_test_123", values: {} },
        { fetcher: fetcher as unknown as typeof fetch },
      ),
    ).rejects.toThrow("upstream gateway timeout");
  });

  it("extracts structured JSON error messages and falls back on empty bodies", async () => {
    const detailFetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ detail: "Invalid API key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", detailFetcher);

    const detailResult = await executors["mistral_ai.list_models"]!({}, createContext());
    expect(detailResult).toMatchObject({
      ok: false,
      error: {
        message: "Invalid API key",
      },
    });

    const emptyFetcher = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", emptyFetcher);

    const emptyResult = await executors["mistral_ai.list_models"]!({}, createContext());
    expect(emptyResult).toMatchObject({
      ok: false,
      error: {
        message: "mistral_ai request failed with 500",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: { message: "Nested error message", type: "auth_error" } }, { status: 401 }),
      ),
    );
    const nestedResult = await executors["mistral_ai.list_models"]!({}, createContext());
    expect(nestedResult).toMatchObject({
      ok: false,
      error: {
        message: "Nested error message",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ detail: [{ msg: "Invalid model name" }] }, { status: 422 })),
    );
    const validationResult = await executors["mistral_ai.list_models"]!({}, createContext());
    expect(validationResult).toMatchObject({
      ok: false,
      error: {
        message: "Invalid model name",
      },
    });
  });
});
