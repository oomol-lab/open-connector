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
  it.each([
    ["list_charges", "charges", { customer: "cus_1" }, "customer=cus_1"],
    ["list_invoices", "invoices", { status: "open" }, "status=open"],
    ["list_subscriptions", "subscriptions", { status: "all" }, "status=all"],
  ])("%s reads one page with its filters", async (action, key, filter, query) => {
    const page = { object: "list", url: `/v1/${key}`, has_more: false, data: [{ id: "obj_1" }] };
    const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json(page));
    vi.stubGlobal("fetch", fetcher);

    const result = await executors[`stripe.${action}`]!(
      { limit: 5, created: { gte: 1_700_000_000 }, ...filter },
      createContext(),
    );

    expect(result).toMatchObject({ ok: true, output: { [key]: page } });
    const [url, init] = fetcher.mock.calls[0]!;
    const requested = new URL(String(url));
    expect(init?.method).toBe("GET");
    expect(requested.pathname).toBe(`/v1/${key}`);
    expect(decodeURIComponent(requested.search)).toContain("created[gte]=1700000000");
    expect(requested.search).toContain("limit=5");
    expect(requested.search).toContain(query);
  });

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
