import type { ProviderDefinition } from "../../core/types.ts";

import { cloudbrowserActions } from "./actions.ts";

const service = "cloudbrowser";

export const provider: ProviderDefinition = {
  service,
  displayName: "Cloudbrowser",
  categories: ["Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Personal API Token",
      description:
        "Create a scoped personal API token with rest:read permission: https://cloudbrowser.tv/docs/api-tokens. Requests use Bearer authentication.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://cloudbrowser.tv",
  actions: cloudbrowserActions,
};
