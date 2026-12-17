import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "pplx-test-key",
  values: { apiKey: "pplx-test-key" },
  metadata: {},
  profile: { accountId: "perplexity", displayName: "Perplexity API Key", grantedScopes: [] },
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

describe("perplexity provider runtime", () => {
  it("preserves non-JSON error response bodies", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("502 Bad Gateway from upstream proxy", { status: 502 })),
    );

    const result = await executors["perplexity.list_models"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { message: "502 Bad Gateway from upstream proxy" } });
  });

  it("forwards context.signal to fetcher for actions", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        seenSignal = init?.signal;
        return Response.json({ data: [] });
      }),
    );

    await executors["perplexity.list_models"]!({}, createContext(controller.signal));

    expect(seenSignal).toBe(controller.signal);
  });

  it("forwards signal to fetcher during API key credential validation", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | null | undefined;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenSignal = init?.signal;
      return Response.json({ data: [] });
    });

    await credentialValidators.apiKey!({ apiKey: "pplx-test-key", values: {} }, { fetcher, signal: controller.signal });

    expect(seenSignal).toBe(controller.signal);
  });
});
