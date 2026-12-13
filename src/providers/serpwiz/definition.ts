import type { ProviderDefinition } from "../../core/types.ts";

import { serpwizActions } from "./actions.ts";

const service = "serpwiz";

export const provider: ProviderDefinition = {
  service,
  displayName: "SerpWiz",
  categories: ["Data", "Location"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "SERPWIZ_API_KEY",
      description:
        "SerpWiz API key (starts with sw_live_), sent in the X-API-Key header. Create one at https://serpwiz.com/dashboard/keys. Connecting checks the key against the free account endpoint, so no search is run.",
    },
  ],
  homepageUrl: "https://serpwiz.com",
  actions: serpwizActions,
};
