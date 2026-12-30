import type { ProviderDefinition } from "../../core/types.ts";

import { skipTheRestActions } from "./actions.ts";

/** Skip The Rest provider backed by its public JSON API. */
export const provider: ProviderDefinition = {
  service: "skip_the_rest",
  displayName: "Skip The Rest",
  description:
    "Find online software for small teams, work out what it costs for an exact number of people, compare tools and see what changed. Every price carries the maker's page and the day it was last seen there.",
  categories: ["Data", "Productivity"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://skiptherest.com",
  actions: skipTheRestActions,
};
