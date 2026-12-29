import type { ProviderDefinition } from "../../core/types.ts";

import { gleifActions } from "./actions.ts";

/** GLEIF provider backed by the public LEI API. */
export const provider: ProviderDefinition = {
  service: "gleif",
  displayName: "GLEIF",
  description:
    "Look up companies in the global register of Legal Entity Identifiers (LEI) with their addresses, registration numbers, parent companies and securities.",
  categories: ["Finance", "Data"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://www.gleif.org/en/lei-data/gleif-api",
  actions: gleifActions,
};
