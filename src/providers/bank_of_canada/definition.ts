import type { ProviderDefinition } from "../../core/types.ts";

import { bankOfCanadaActions } from "./actions.ts";

/** Bank of Canada provider backed by the public Valet API. */
export const provider: ProviderDefinition = {
  service: "bank_of_canada",
  displayName: "Bank of Canada",
  description:
    "Read the exchange rates, interest rates, bond yields, price indexes and other statistics that the Bank of Canada publishes.",
  categories: ["Finance", "Data"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://www.bankofcanada.ca/valet/docs",
  actions: bankOfCanadaActions,
};
