import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { orderIdPattern, cursorPattern } from "./constants.ts";

const orderId = s.string("Amazon order number.", { pattern: orderIdPattern.source });
const order = s.requiredObject("One Amazon.ca order.", {
  orderId,
  purchaseDate: s.string("Order placed date, YYYY-MM-DD.", { format: "date" }),
  url: s.string("Amazon.ca order details link."),
  items: s.array(
    s.requiredObject("One line from the order.", {
      name: s.string(),
      quantity: s.integer("Number purchased.", { minimum: 1 }),
      price: s.nullableNumber("Item price in CAD as displayed by Amazon. Use get_order when history omits it."),
      url: s.nullableString("Product page when Amazon supplies a product link."),
    }),
  ),
});

export const amazonActions: ActionDefinition[] = [
  defineProviderAction("amazon_orders", {
    name: "list_orders",
    operationType: "read",
    description:
      "Read a page of the signed-in buyer's Amazon.ca order history. Repeat with the same year and nextCursor until null. Use get_order for individual prices.",
    inputSchema: s.object({
      year: s.integer("Calendar year. Defaults to the current year in Toronto.", { minimum: 1995, maximum: 9999 }),
      cursor: s.string("Continuation returned by list_orders.", { pattern: cursorPattern.source }),
    }),
    outputSchema: s.requiredObject("Order history page.", {
      year: s.integer(),
      availableYears: s.array(s.integer()),
      orders: s.array(order),
      nextCursor: s.nullableString("Offset for the next page, or null at the end of this year."),
    }),
  }),
  defineProviderAction("amazon_orders", {
    name: "get_order",
    operationType: "read",
    description: "Read one Amazon.ca purchase, including item names, quantities, displayed prices and product links.",
    inputSchema: s.requiredObject("Order from list_orders.", { orderId }),
    outputSchema: order,
  }),
];
