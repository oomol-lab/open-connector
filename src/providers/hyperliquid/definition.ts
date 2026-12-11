import type { ProviderDefinition } from "../../core/types.ts";

import { hyperliquidActions } from "./actions.ts";

const service = "hyperliquid";

export const provider: ProviderDefinition = {
  service,
  displayName: "Hyperliquid",
  description:
    "Read public Hyperliquid account state by address, including perpetual positions, spot balances, open orders, and fills, plus current mid prices.",
  categories: ["Finance", "Data"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://hyperliquid.xyz",
  actions: hyperliquidActions,
};
