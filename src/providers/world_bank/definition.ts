import type { ProviderDefinition } from "../../core/types.ts";

import { worldBankActions } from "./actions.ts";

/** World Bank provider backed by the public Indicators API. */
export const provider: ProviderDefinition = {
  service: "world_bank",
  displayName: "World Bank",
  description:
    "Read the World Bank's figures on the economy, population, health, education and climate of every country, some of them going back to 1960.",
  categories: ["Data", "Finance"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://datahelpdesk.worldbank.org/knowledgebase/articles/889392",
  actions: worldBankActions,
};
