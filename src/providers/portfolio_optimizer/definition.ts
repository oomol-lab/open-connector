import type { ProviderDefinition } from "../../core/types.ts";

import { portfolioOptimizerActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "portfolio_optimizer",
  displayName: "Portfolio Optimizer",
  categories: ["Finance", "Data & Analytics"],
  homepageUrl: "https://portfoliooptimizer.io/",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "PORTFOLIO_OPTIMIZER_API_KEY",
      description:
        "Obtain a Portfolio Optimizer API key by supporting the service as described at https://docs.portfoliooptimizer.io/#overview--api-key. Requests send the key in X-API-Key. Connecting runs a small equal-weight calculation.",
    },
  ],
  actions: portfolioOptimizerActions,
};
