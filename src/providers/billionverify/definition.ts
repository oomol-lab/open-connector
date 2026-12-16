import type { ProviderDefinition } from "../../core/types.ts";

import { billionverifyActions } from "./actions.ts";

/** BillionVerify email verification: single addresses, up to 50 per request, or whole files. */
export const provider: ProviderDefinition = {
  service: "billionverify",
  displayName: "BillionVerify",
  categories: ["Communication", "Marketing"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "BILLIONVERIFY_API_KEY",
      description:
        "BillionVerify API key, sent in the BV-API-KEY header. Create one in the BillionVerify dashboard under API Keys. API reference: https://billionverify.com/docs/api-reference.",
    },
  ],
  homepageUrl: "https://billionverify.com",
  actions: billionverifyActions,
};
