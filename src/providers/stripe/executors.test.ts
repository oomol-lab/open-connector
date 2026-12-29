import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "sk_test_123",
  values: { apiKey: "sk_test_123" },
  metadata: {},
  profile: { accountId: "acct_123", displayName: "Stripe API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return { signal, getCredential: async () => apiKeyCredential };
}

beforeEach(setupProviderFetchTest);

describe("stripe provider executors", () => {
  it("preserves non-JSON error response bodies instead of failing on a consumed stream", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("502 Bad Gateway from upstream proxy", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["stripe.identify_account"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "502 Bad Gateway from upstream proxy",
      },
    });
  });

  it("extracts structured JSON error messages and falls back on empty bodies", async () => {
    const jsonFetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: "Invalid API Key provided" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", jsonFetcher);

    const jsonResult = await executors["stripe.identify_account"]!({}, createContext());
    expect(jsonResult).toMatchObject({
      ok: false,
      error: {
        message: "Invalid API Key provided",
      },
    });

    const emptyFetcher = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", emptyFetcher);

    const emptyResult = await executors["stripe.identify_account"]!({}, createContext());
    expect(emptyResult).toMatchObject({
      ok: false,
      error: {
        message: "Stripe request failed with status 500",
      },
    });
  });

  it("encodes array parameters with Stripe bracket indices", async () => {
    const requests: Array<{ url: string; body: string }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ id: "prod_123", object: "product", data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);

    await executors["stripe.create_product"]!(
      { name: "Pro", images: ["https://example.com/a.png", "https://example.com/b.png"] },
      createContext(),
    );
    await executors["stripe.list_products"]!({ ids: ["prod_1", "prod_2"] }, createContext());

    expect([...new URLSearchParams(requests[0]!.body)]).toEqual([
      ["name", "Pro"],
      ["images[0]", "https://example.com/a.png"],
      ["images[1]", "https://example.com/b.png"],
    ]);
    expect([...new URL(requests[1]!.url).searchParams]).toEqual([
      ["ids[0]", "prod_1"],
      ["ids[1]", "prod_2"],
    ]);
  });

  it("forwards abort signal across stripe action executors", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | null | undefined> = [];
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenSignals.push(init?.signal);
      return new Response(JSON.stringify({ id: "acct_123", object: "account", deleted: true, data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);

    const context = createContext(controller.signal);

    await executors["stripe.identify_account"]!({}, context);
    await executors["stripe.create_customer"]!({ email: "a@example.com" }, context);
    await executors["stripe.get_customer"]!({ customerId: "cus_123" }, context);
    await executors["stripe.list_customers"]!({}, context);
    await executors["stripe.delete_customer"]!({ customerId: "cus_123" }, context);
    await executors["stripe.create_product"]!({ name: "Pro" }, context);
    await executors["stripe.get_product"]!({ productId: "prod_123" }, context);
    await executors["stripe.create_price"]!({ product: "prod_123", unit_amount: 1000, currency: "usd" }, context);
    await executors["stripe.get_price"]!({ priceId: "price_123" }, context);

    expect(seenSignals).toHaveLength(9);
    for (const signal of seenSignals) {
      expect(signal).toBe(controller.signal);
    }
  });

  it("forwards abort signal in apiKey credential validator", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response(JSON.stringify({ id: "acct_123", email: "billing@example.com" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const result = await credentialValidators.apiKey!(
      { apiKey: "sk_test_123", values: {} },
      { fetcher: fetcher as unknown as typeof fetch, signal: controller.signal },
    );

    expect(result).toMatchObject({ profile: { accountId: "acct_123" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });
});
