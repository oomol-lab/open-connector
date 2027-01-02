import type { ProviderDefinition } from "../../core/types.ts";

import { olostepActions } from "./actions.ts";

const service = "olostep";

export const provider: ProviderDefinition = {
  service,
  displayName: "Olostep",
  categories: ["AI", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "OLOSTEP_API_KEY",
      description:
        "Olostep API key used with the Authorization: Bearer <apiKey> header. Create one in the Olostep dashboard: https://www.olostep.com/dashboard/api-keys.",
    },
  ],
  homepageUrl: "https://www.olostep.com",
  actions: olostepActions,
};
