import type { ProviderDefinition } from "../../core/types.ts";

import { amazonActions } from "./actions.ts";

export const nodeOnly = true;

export const provider: ProviderDefinition = {
  service: "amazon_orders",
  displayName: "Amazon.ca Orders",
  description: "Read your own Amazon.ca purchases live using the account linked on this Mac.",
  categories: ["Data"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://www.amazon.ca/your-orders/orders",
  actions: amazonActions,
};
