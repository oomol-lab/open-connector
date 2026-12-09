import type { ProviderDefinition } from "../../core/types.ts";

import { cloudbrowserActions } from "./actions.ts";

const service = "cloudbrowser";

export const provider: ProviderDefinition = {
  service,
  displayName: "Cloudbrowser",
  description: "Read Cloudbrowser workspace browser inventory and plan usage.",
  categories: ["Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Token",
      placeholder: "cloudbrowser_token",
      description:
        "Cloudbrowser personal API token with the rest:read permission, sent as a Bearer token. Create a scoped token in Cloudbrowser token settings: https://cloudbrowser.tv/docs/api-tokens",
    },
  ],
  homepageUrl: "https://cloudbrowser.tv",
  actions: cloudbrowserActions,
};
