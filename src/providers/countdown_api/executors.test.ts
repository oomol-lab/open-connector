import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { countdownApiActions } from "./actions.ts";
import { countdownApiActionHandlers } from "./executors.ts";

function stubCountdownApi(payload: unknown): { fetcher: ProviderFetch; urls: URL[] } {
  const urls: URL[] = [];
  const fetcher: ProviderFetch = async (input) => {
    urls.push(new URL(String(input)));
    return Response.json(payload);
  };
  return { fetcher, urls };
}

const context = (fetcher: ProviderFetch) => ({ apiKey: "test-key", fetcher });

describe("countdown_api query parameters", () => {
  it("sends the documented api_key on the account request", async () => {
    const { fetcher, urls } = stubCountdownApi({ request_info: { success: true }, account_info: {} });

    await countdownApiActionHandlers.get_account!({}, context(fetcher));

    expect(urls[0]?.origin).toBe("https://api.countdownapi.com");
    expect(urls[0]?.pathname).toBe("/account");
    expect(urls[0]?.searchParams.get("api_key")).toBe("test-key");
  });

  it("sends documented snake_case names for every search filter", async () => {
    const { fetcher, urls } = stubCountdownApi({ request_info: { success: true } });

    await countdownApiActionHandlers.search_products!(
      {
        search_term: "memory cards",
        ebay_domain: "ebay.com",
        page: 2,
        max_page: 3,
        category_id: "139973",
        listing_type: "buy_it_now",
        condition: "open_box",
        sort_by: "price_high_to_low",
        num: 120,
        facets: "brand=sandisk",
        authorized_sellers: true,
        returns_accepted: true,
        free_returns: false,
        authenticity_verified: true,
        deals_and_savings: true,
        sale_items: true,
        allow_rewritten_results: false,
        customer_location: "us",
        customer_zipcode: "90210",
        include_fields: "title,price",
        exclude_fields: "seller",
      },
      context(fetcher),
    );

    const params = urls[0]!.searchParams;
    expect(urls[0]?.pathname).toBe("/request");
    expect(params.get("api_key")).toBe("test-key");
    expect(params.get("type")).toBe("search");
    expect(params.get("search_term")).toBe("memory cards");
    expect(params.get("ebay_domain")).toBe("ebay.com");
    expect(params.get("page")).toBe("2");
    expect(params.get("max_page")).toBe("3");
    expect(params.get("category_id")).toBe("139973");
    expect(params.get("listing_type")).toBe("buy_it_now");
    expect(params.get("condition")).toBe("open_box");
    expect(params.get("sort_by")).toBe("price_high_to_low");
    expect(params.get("num")).toBe("120");
    expect(params.get("facets")).toBe("brand=sandisk");
    expect(params.get("authorized_sellers")).toBe("true");
    expect(params.get("returns_accepted")).toBe("true");
    expect(params.get("free_returns")).toBe("false");
    expect(params.get("authenticity_verified")).toBe("true");
    expect(params.get("deals_and_savings")).toBe("true");
    expect(params.get("sale_items")).toBe("true");
    expect(params.get("allow_rewritten_results")).toBe("false");
    expect(params.get("customer_location")).toBe("us");
    expect(params.get("customer_zipcode")).toBe("90210");
    expect(params.get("include_fields")).toBe("title,price");
    expect(params.get("exclude_fields")).toBe("seller");
    expect(params.has("api key")).toBe(false);
  });

  it("sends documented names for autocomplete and product lookups", async () => {
    const { fetcher, urls } = stubCountdownApi({ request_info: { success: true } });

    await countdownApiActionHandlers.autocomplete!(
      { search_term: "iphone", ebay_domain: "ebay.co.uk" },
      context(fetcher),
    );
    await countdownApiActionHandlers.get_product!(
      {
        gtin: "9780596520687",
        ebay_domain: "ebay.com",
        skip_gtin_cache: true,
        include_parts_compatibility: true,
        include_fields: "title",
      },
      context(fetcher),
    );

    const [autocomplete, product] = urls.map((url) => url.searchParams);
    expect(autocomplete?.get("type")).toBe("autocomplete");
    expect(autocomplete?.get("search_term")).toBe("iphone");
    expect(autocomplete?.get("ebay_domain")).toBe("ebay.co.uk");

    expect(product?.get("type")).toBe("product");
    expect(product?.get("gtin")).toBe("9780596520687");
    expect(product?.get("skip_gtin_cache")).toBe("true");
    expect(product?.get("include_parts_compatibility")).toBe("true");
    expect(product?.get("include_fields")).toBe("title");
  });
});

describe("countdown_api action schemas", () => {
  it.each([
    {
      name: "documented",
      filters: { listing_type: "buy_it_now", condition: "open_box", sort_by: "price_high_to_low" },
    },
    {
      name: "legacy",
      filters: {
        listing_type: "buy it now",
        condition: "open box",
        sort_by: "price high to low",
        sold_items: true,
        completed_items: false,
      },
    },
  ])("accepts $name filters and sends only documented parameters", async ({ filters }) => {
    const search = countdownApiActions.find((action) => action.name === "search_products")!;
    const { fetcher, urls } = stubCountdownApi({ request_info: { success: true } });

    const input = { search_term: "memory cards", ...filters };
    const result = await executeAction(
      search,
      async () => ({
        ok: true,
        output: await countdownApiActionHandlers.search_products!(input, context(fetcher)),
      }),
      input,
      { getCredential: async () => undefined },
    );

    expect(result.ok).toBe(true);
    const params = urls[0]!.searchParams;
    expect(params.get("listing_type")).toBe("buy_it_now");
    expect(params.get("condition")).toBe("open_box");
    expect(params.get("sort_by")).toBe("price_high_to_low");
    expect(params.has("sold_items")).toBe(false);
    expect(params.has("completed_items")).toBe(false);
  });
});
