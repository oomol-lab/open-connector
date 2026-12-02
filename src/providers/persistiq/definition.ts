import type { ProviderDefinition } from "../../core/types.ts";

import { persistiqActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "persistiq",
  displayName: "PersistIQ",
  categories: ["Marketing", "Productivity"],
  homepageUrl: "https://www.persistiq.com/",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "PERSISTIQ_API_KEY",
      description:
        "Copy your company API key from Settings > Integrations > API Key in PersistIQ: https://app.persistiq.com/. The key is sent in the x-api-key header.",
    },
  ],
  actions: persistiqActions,
};
