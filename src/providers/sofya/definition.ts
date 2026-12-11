import type { ProviderDefinition } from "../../core/types.ts";

import { sofyaActions } from "./actions.ts";

const service = "sofya";

export const provider: ProviderDefinition = {
  service,
  displayName: "Sofya",
  categories: ["AI", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sofya_live_...",
      description:
        "Sofya API key used with the Authorization: Bearer <apiKey> header. Create one on the Sofya dashboard: https://sofya.co/dashboard.",
    },
  ],
  homepageUrl: "https://sofya.co",
  actions: sofyaActions,
};
