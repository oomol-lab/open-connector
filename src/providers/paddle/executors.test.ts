import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "pdl_test_key_123",
  values: { apiKey: "pdl_test_key_123" },
  metadata: {},
  profile: { accountId: "paddle-api-key", displayName: "Paddle API Key", grantedScopes: [] },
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

describe("paddle provider executors", () => {
  it("forwards abort signal across paddle action executors", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | null | undefined> = [];
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenSignals.push(init?.signal);
      return new Response(JSON.stringify({ data: [], meta: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);

    const context = createContext(controller.signal);

    await executors["paddle.list_products"]!({}, context);
    await executors["paddle.get_product"]!({ id: "pro_123" }, context);
    await executors["paddle.create_product"]!({ name: "Test", tax_category: "standard" }, context);
    await executors["paddle.update_product"]!({ id: "pro_123", name: "Updated" }, context);

    expect(seenSignals).toHaveLength(4);
    expect(seenSignals.every((signal) => signal === controller.signal)).toBe(true);
  });

  it("forwards abort signal in apiKey credential validator", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
      return new Response(JSON.stringify({ data: [], meta: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await credentialValidators.apiKey!(
      { apiKey: "pdl_test_key_123", values: { apiKey: "pdl_test_key_123" } },
      { fetcher: fetcher as unknown as typeof fetch, signal: controller.signal },
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it("maps aborted fetch requests to 504 timeout errors", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn(async () => {
      const error = new Error("The operation was aborted");
      error.name = "AbortError";
      throw error;
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "pdl_test_key_123", values: { apiKey: "pdl_test_key_123" } },
        { fetcher: fetcher as unknown as typeof fetch, signal: controller.signal },
      ),
    ).rejects.toMatchObject({
      status: 504,
      message: "Paddle request timed out",
    });
  });

  it("maps aborted response body reads to 504 timeout errors", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn(async () => {
      const response = new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      vi.spyOn(response, "text").mockRejectedValue(
        Object.assign(new Error("The operation was aborted"), { name: "AbortError" }),
      );
      return response;
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "pdl_test_key_123", values: { apiKey: "pdl_test_key_123" } },
        { fetcher: fetcher as unknown as typeof fetch, signal: controller.signal },
      ),
    ).rejects.toMatchObject({
      status: 504,
      message: "Paddle request timed out",
    });
  });
});
