import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "rnd_test_123",
  values: { apiKey: "rnd_test_123" },
  metadata: {},
  profile: { accountId: "usr_123", displayName: "Render API Key", grantedScopes: [] },
};

function createContext(): ExecutionContext {
  return {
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

describe("render provider executors", () => {
  it("preserves non-JSON error response bodies instead of failing on a consumed stream", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("502 Bad Gateway from upstream proxy", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["render.get_current_user"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "502 Bad Gateway from upstream proxy",
      },
    });
  });

  it("extracts structured JSON error messages and falls back on empty or unstructured JSON bodies", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: "Invalid Render API key" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    const jsonResult = await executors["render.get_current_user"]!({}, createContext());
    expect(jsonResult).toMatchObject({
      ok: false,
      error: {
        message: "Invalid Render API key",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({}), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    const emptyJsonResult = await executors["render.get_current_user"]!({}, createContext());
    expect(emptyJsonResult).toMatchObject({
      ok: false,
      error: {
        message: "Render request failed with 500",
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );

    const emptyResult = await executors["render.get_current_user"]!({}, createContext());
    expect(emptyResult).toMatchObject({
      ok: false,
      error: {
        message: "Render request failed with 500",
      },
    });
  });
});
