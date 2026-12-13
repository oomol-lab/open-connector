import type { ExecutionContext } from "../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { provider, shopifyAdmin } from "../../examples/shopify-admin/definition.ts";
import { credentialValidators, executors, proxy } from "../../examples/shopify-admin/executors.ts";
import { buildShopifyApiBaseUrl } from "../providers/shopify/client.ts";
import { provider as shopify } from "../providers/shopify/definition.ts";
import { registerCustomProviders } from "./custom-providers.ts";

const profile = { accountId: "shopify_admin:example.myshopify.com", displayName: "Example", grantedScopes: [] };
function connection(clientId = "client-id"): ExecutionContext {
  return {
    async getCredential(service) {
      expect(service).toBe("shopify_admin");
      return {
        authType: "api_key",
        apiKey: clientId,
        values: { shopDomain: "example.myshopify.com", clientSecret: "client-secret" },
        profile,
        metadata: {},
      };
    },
  };
}
const context = connection();

afterEach(() => vi.unstubAllGlobals());

function mockShopify(clientId = "client-id") {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith("/admin/oauth/access_token")) {
      expect(new URLSearchParams(String(init?.body)).get("client_id")).toBe(clientId);
      expect(new URLSearchParams(String(init?.body)).get("client_secret")).toBe("client-secret");
      return Response.json({ access_token: "access-token", scope: "read_orders", expires_in: 3600 });
    }
    expect(new Headers(init?.headers).get("x-shopify-access-token")).toBe("access-token");
    return Response.json({
      data: {
        shop: {
          id: "gid://shopify/Shop/1",
          name: "Example",
          myshopifyDomain: "example.myshopify.com",
          primaryDomain: null,
        },
        orders: {
          edges: [],
          pageInfo: { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null },
        },
      },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  return { requests, fetcher };
}

describe("existing local Shopify connections", () => {
  it("registers the alias separately and loads its executors on demand", async () => {
    const load = vi.fn(shopifyAdmin.load);
    const registry = registerCustomProviders({
      bundledModules: {},
      bundledServices: ["shopify"],
      customProviders: [{ definition: shopifyAdmin.definition, load }],
    });
    expect(load).not.toHaveBeenCalled();
    expect((await registry.shopify_admin!()).executors).toBe(executors);
    expect(load).toHaveBeenCalledOnce();
    expect(shopifyAdmin.definition.triggers).toEqual([]);
  });

  it("shares upstream action schemas under the existing service IDs", () => {
    for (const action of provider.actions) {
      expect(action.id).toBe(`shopify_admin.${action.name}`);
      expect(action.inputSchema).toBe(shopify.actions.find((entry) => entry.name === action.name)?.inputSchema);
      expect(executors[`shopify_admin.${action.name}`]).toBeTypeOf("function");
    }
  });

  it("exchanges client credentials for actions and omits protected order fields", async () => {
    const { requests } = mockShopify("orders-app");
    const orders = connection("orders-app");
    const result = await executors["shopify_admin.list_orders"]!({ first: 1 }, orders);
    expect(result).toMatchObject({ ok: true, output: { orders: [] } });
    await executors["shopify_admin.list_orders"]!({ first: 1 }, orders);
    expect(requests.filter((r) => r.url.endsWith("/admin/oauth/access_token"))).toHaveLength(1);
    expect(requests).toHaveLength(3);
    expect(JSON.parse(String(requests[1].init?.body)).query).not.toMatch(/\b(email|phone|customer)\b/u);
  });

  it("uses refreshed access tokens for proxies and preserves validation identity", async () => {
    const { requests, fetcher } = mockShopify();
    expect(
      await proxy({ endpoint: "/graphql.json", method: "POST", body: { query: "query { shop { id } }" } }, context),
    ).toMatchObject({ ok: true });
    expect(requests.map(({ url }) => url)).toEqual([
      "https://example.myshopify.com/admin/oauth/access_token",
      `${buildShopifyApiBaseUrl("example.myshopify.com")}/graphql.json`,
    ]);
    expect(new Headers(requests[1].init?.headers).get("content-type")).toBe("application/json");
    const result = await credentialValidators.apiKey!(
      { apiKey: "client-id", values: { shopDomain: "example.myshopify.com", clientSecret: "client-secret" } },
      { fetcher: fetcher as typeof fetch },
    );
    expect(result).toMatchObject({
      profile: { accountId: "shopify_admin:example.myshopify.com" },
      grantedScopes: ["read_orders"],
    });
  });

  it("uses an existing access token directly for a local API key connection", async () => {
    const { requests } = mockShopify();
    const result = await proxy(
      { endpoint: "/shop.json", method: "GET" },
      {
        async getCredential(service) {
          expect(service).toBe("shopify_admin");
          return {
            authType: "api_key",
            apiKey: "access-token",
            values: { shopDomain: "example.myshopify.com" },
            profile,
            metadata: {},
          };
        },
      },
    );
    expect(result).toMatchObject({ ok: true });
    expect(requests.map(({ url }) => url)).toEqual([`${buildShopifyApiBaseUrl("example.myshopify.com")}/shop.json`]);
  });

  it("rejects a URL for another shop before exchanging credentials", async () => {
    const { fetcher } = mockShopify();
    const result = await proxy({ endpoint: "https://other.myshopify.com/shop.json", method: "GET" }, context);
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
