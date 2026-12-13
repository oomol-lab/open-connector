import type { ShopifyActionHandler } from "../../src/providers/shopify/context.ts";

import { optionalRecord, optionalString } from "../../src/core/cast.ts";
import { requiredResponseRecord } from "../../src/providers/provider-runtime.ts";
import { requestShopifyGraphQL } from "../../src/providers/shopify/client.ts";
import {
  connectionVariables,
  normalizePageInfo,
  readEdges,
  readNullableObject,
  readRequiredString,
} from "../../src/providers/shopify/runtime-common.ts";

// Keep the host's result shape while requesting no protected customer fields.
const fields = `
  id name createdAt updatedAt displayFinancialStatus displayFulfillmentStatus currencyCode
  currentTotalPriceSet { shopMoney { amount currencyCode } }
`;

function orderSummary(raw: Record<string, unknown>): Record<string, unknown> {
  const money = optionalRecord(optionalRecord(raw.currentTotalPriceSet)?.shopMoney);
  return {
    id: readRequiredString(raw, "id"),
    name: readRequiredString(raw, "name"),
    email: null,
    phone: null,
    customerId: null,
    customerDisplayName: null,
    displayFinancialStatus: optionalString(raw.displayFinancialStatus) ?? null,
    displayFulfillmentStatus: optionalString(raw.displayFulfillmentStatus) ?? null,
    currencyCode: optionalString(raw.currencyCode) ?? null,
    createdAt: optionalString(raw.createdAt) ?? null,
    updatedAt: optionalString(raw.updatedAt) ?? null,
    totalAmount: optionalString(money?.amount) ?? null,
    totalCurrencyCode: optionalString(money?.currencyCode) ?? null,
    raw,
  };
}

export const orderReads: Record<string, ShopifyActionHandler> = {
  async list_orders(input, context) {
    const payload = await requestShopifyGraphQL(context, context.fetcher, {
      query: `query OrderSummaries($first: Int, $after: String, $query: String) {
        orders(first:$first,after:$after,query:$query) {
          edges { cursor node { ${fields} } }
          pageInfo { hasNextPage hasPreviousPage startCursor endCursor }
        }
      }`,
      variables: connectionVariables(input),
    });
    const orders = requiredResponseRecord(requiredResponseRecord(payload.data, "data").orders, "orders");
    return {
      orders: readEdges(orders).map((edge) => ({
        ...orderSummary(requiredResponseRecord(edge.node, "node")),
        cursor: optionalString(edge.cursor) ?? null,
      })),
      pageInfo: normalizePageInfo(requiredResponseRecord(orders.pageInfo, "pageInfo")),
    };
  },
  async get_order(input, context) {
    const payload = await requestShopifyGraphQL(context, context.fetcher, {
      query: `query OrderSummary($id: ID!) { order(id:$id) { ${fields} } }`,
      variables: { id: input.id },
    });
    const order = readNullableObject(requiredResponseRecord(payload.data, "data").order, "order");
    return { order: order ? orderSummary(order) : null };
  },
};
