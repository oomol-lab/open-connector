import type { ActionDefinition, ActionOperationType, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
type Fields = Record<string, JsonSchema>;
interface Route {
  name: string;
  description: string;
  path: string;
  input?: Fields;
  query?: Fields;
  excludedInput?: JsonSchema;
  data?: JsonSchema;
  method?: "POST" | "PUT";
  operationType?: ActionOperationType;
}
const item_id = s.string("Listing ID including the site prefix.", { pattern: "^[A-Za-z0-9]+$" });
const category_id = s.string("Category ID including the site prefix.", {
  pattern: "^[A-Za-z0-9]+$",
});
export const defaultSiteId = "MLB";
const site_id = s.string("Site code. Defaults to MLB for Brazil.", {
  pattern: "^[A-Z]{3}$",
  default: defaultSiteId,
});
const shipment_id = s.string("Shipment ID from the order.", { pattern: "^[0-9]+$" });
const question_id = s.string("Buyer question ID.", { pattern: "^[1-9][0-9]*$" });
const plain_text = s.nonWhitespaceString("Plain text description with optional line breaks.");
const page = {
  limit: s.integer("Number of records to return.", { minimum: 1 }),
  offset: s.integer("Number of records to skip.", { minimum: 0 }),
};
const record = s.looseObject("Resource returned by Mercado Livre.");
const records = s.array("Matching resources.", record);
const listing = {
  title: s.nonWhitespaceString("Listing title for the classic model."),
  family_name: s.nonWhitespaceString("Family name for User Products listings."),
  price: s.number("Unit price in the listing currency.", { minimum: 0 }),
  available_quantity: s.integer("Units available for sale.", { minimum: 0 }),
  attributes: s.array(
    "Product attributes for the selected category.",
    s.looseObject("Attribute with id and value_id or value_name."),
  ),
  pictures: s.array("Listing images.", s.looseObject("Picture with a source URL or an existing picture ID.")),
};
const descriptionInput = { item_id, plain_text };
const itemSearch = {
  ...page,
  status: s.nonEmptyString("Listing status such as active or paused."),
  sku: s.nonEmptyString("Custom seller field value."),
  seller_sku: s.nonEmptyString("Value of the SELLER_SKU attribute."),
  orders: s.nonEmptyString("Listing sort option returned in available_orders."),
  search_type: s.stringEnum("Use scan to retrieve more than 1000 listings without offset.", ["scan"]),
  scroll_id: s.nonEmptyString("Continuation cursor returned by the previous scan."),
};
export const routes: Route[] = [
  {
    name: "get_me",
    description: "Get the connected Mercado Livre account.",
    path: "/users/me",
  },
  {
    name: "list_sites",
    description: "List Mercado Livre marketplaces and site codes.",
    path: "/sites",
    data: records,
  },
  {
    name: "list_categories",
    description: "List top-level categories for a site.",
    path: "/sites/:site_id/categories",
    input: { site_id: s.optional(site_id) },
    data: records,
  },
  {
    name: "predict_category",
    description: "Suggest listing categories from a product title.",
    path: "/sites/:site_id/domain_discovery/search",
    input: { site_id: s.optional(site_id) },
    query: { q: s.nonWhitespaceString("Product title.") },
    data: records,
  },
  {
    name: "get_category",
    description: "Get a category, its ancestry, children and listing settings.",
    path: "/categories/:category_id",
    input: { category_id },
  },
  {
    name: "list_category_attributes",
    description: "List supported and required category attributes.",
    path: "/categories/:category_id/attributes",
    input: { category_id },
    data: records,
  },
  {
    name: "search_my_items",
    description: "Search the connected seller's listings by status or SKU.",
    path: "/users/:seller/items/search",
    query: itemSearch,
    excludedInput: {
      required: ["offset"],
      anyOf: [{ required: ["search_type"] }, { required: ["scroll_id"] }],
    },
    data: s.looseObject("Seller listing search page.", {
      results: s.array("Matching listing IDs.", item_id),
      paging: record,
      scroll_id: itemSearch.scroll_id,
    }),
  },
  {
    name: "get_item_prices",
    description: "Get prices for a listing, including quantity pricing when available.",
    path: "/items/:item_id/prices",
    input: { item_id },
  },
  {
    name: "get_item",
    description: "Get listing details including price, stock and variations.",
    path: "/items/:item_id",
    input: { item_id },
  },
  {
    name: "get_items",
    description: "Fetch up to 20 listings and inspect individual response codes.",
    path: "/items",
    query: {
      ids: s.array("Listing IDs.", item_id, { minItems: 1, maxItems: 20 }),
      attributes: s.array("Limit the response to these fields.", s.nonWhitespaceString("Listing field name."), {
        minItems: 1,
      }),
    },
    data: s.array(
      "Individual listing responses.",
      s.looseObject("Listing response.", {
        code: s.integer("HTTP status for this listing."),
        body: record,
      }),
    ),
  },
  {
    name: "get_item_description",
    description: "Get the plain text description of a listing.",
    path: "/items/:item_id/description",
    input: { item_id },
  },
  {
    name: "create_item",
    description: "Publish a listing using category-specific fields and the seller's listing model.",
    method: "POST",
    path: "/items",
    input: {
      item: s.looseObject(
        "Listing payload. Use family_name for User Products or title for classic listings. Add required category fields.",
        {
          ...listing,
          category_id,
          currency_id: s.nonEmptyString("Currency code such as BRL."),
          listing_type_id: s.nonEmptyString("Listing type such as gold_special."),
          condition: s.nonEmptyString("Item condition such as new."),
          buying_mode: s.nonEmptyString("Buying mode such as buy_it_now."),
        },
        { required: ["category_id"] },
      ),
    },
  },
  {
    name: "update_item",
    description: "Change listing fields such as price or stock. This can also close or delete a listing.",
    method: "PUT",
    operationType: "destructive",
    path: "/items/:item_id",
    input: {
      item_id,
      changes: s.looseObject(
        "Changed fields only. Include all entries when replacing a collection.",
        { ...listing, status: s.nonEmptyString("Listing state such as active, paused or closed.") },
        { minProperties: 1 },
      ),
    },
  },
  {
    name: "add_item_description",
    description: "Add a first description to an existing listing.",
    method: "POST",
    path: "/items/:item_id/description",
    input: descriptionInput,
  },
  {
    name: "update_item_description",
    description: "Replace the existing listing description.",
    method: "PUT",
    path: "/items/:item_id/description",
    input: descriptionInput,
  },
  {
    name: "search_orders",
    description: "Search the connected seller's orders by status, dates or keyword.",
    path: "/orders/search",
    query: {
      ...page,
      "q": s.nonEmptyString("Order search term."),
      "sort": s.stringEnum("Sort by order date.", ["date_asc", "date_desc"]),
      "order.status": s.nonEmptyString("Order status such as paid."),
      "order.date_created.from": s.nonEmptyString("Creation time from, in ISO 8601 with offset."),
      "order.date_created.to": s.nonEmptyString("Creation time to, in ISO 8601 with offset."),
      "order.date_last_updated.from": s.nonEmptyString("Last update from, in ISO 8601 with offset."),
      "order.date_last_updated.to": s.nonEmptyString("Last update to, in ISO 8601 with offset."),
    },
    data: s.looseObject("Order search page.", { results: records, paging: record }),
  },
  {
    name: "get_order",
    description: "Get order details and shipment reference.",
    path: "/orders/:order_id",
    input: { order_id: s.string("Order ID.", { pattern: "^[0-9]+$" }) },
  },
  {
    name: "get_shipment",
    description: "Get shipment status, delivery and tracking details.",
    path: "/shipments/:shipment_id",
    input: { shipment_id },
  },
  {
    name: "list_shipment_history",
    description: "List changes to the shipment status over time.",
    path: "/shipments/:shipment_id/history",
    input: { shipment_id },
    data: records,
  },
  {
    name: "list_shipment_items",
    description: "List items included in a shipment.",
    path: "/shipments/:shipment_id/items",
    input: { shipment_id },
    data: records,
  },
  {
    name: "get_shipment_costs",
    description: "Get shipping costs for the sender and receiver.",
    path: "/shipments/:shipment_id/costs",
    input: { shipment_id },
  },
  {
    name: "search_questions",
    description: "Find buyer questions for the connected seller.",
    path: "/questions/search",
    query: {
      ...page,
      item_id,
      status: s.nonEmptyString("Question status such as UNANSWERED."),
      sort_fields: s.nonEmptyString("Comma-separated fields such as date_created."),
      sort_types: s.stringEnum("Question sort direction.", ["ASC", "DESC"]),
    },
    data: s.looseObject("Buyer question search page.", {
      questions: records,
      total: s.integer("Total matching questions."),
    }),
  },
  {
    name: "get_question",
    description: "Get a buyer question and its answer.",
    path: "/questions/:question_id",
    input: { question_id },
  },
  {
    name: "answer_question",
    description: "Send a public answer to a buyer question.",
    path: "/answers",
    method: "POST",
    input: { question_id, text: s.nonWhitespaceString("Reply text visible to buyers.") },
  },
];
export const actions: ActionDefinition[] = routes.map((route) => {
  const operationType = route.operationType ?? (route.method ? "write" : "read");
  const optional = Object.keys(route.query ?? {}).filter(
    (key) => key !== "ids" && !(key === "q" && route.name === "predict_category"),
  );
  return defineProviderAction("mercado_livre", {
    name: route.name,
    description: route.description,
    operationType,
    requiredScopes: [operationType === "read" ? "read" : "write"],
    inputSchema: {
      ...s.object("Request parameters.", { ...route.input, ...route.query }, { optional }),
      ...(route.excludedInput ? { not: route.excludedInput } : {}),
    },
    outputSchema: s.requiredObject("Mercado Livre response.", { data: route.data ?? record }),
  });
});
