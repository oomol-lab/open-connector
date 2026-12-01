import type { ProviderDefinition } from "../../core/types.ts";

import { hevyActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "hevy",
  displayName: "Hevy",
  homepageUrl: "https://www.hevyapp.com/",
  categories: ["Productivity", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "HEVY_API_KEY",
      description:
        "Hevy Pro API key from https://hevy.com/settings?developer. The API is available to Hevy Pro subscribers only. Sent as the api-key header.",
    },
  ],
  actions: hevyActions,
};
