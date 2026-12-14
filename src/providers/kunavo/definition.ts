import type { ProviderDefinition } from "../../core/types.ts";

import { kunavoActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "kunavo",
  displayName: "Kunavo",
  description: "Find chat models on Kunavo and send messages through its OpenAI-compatible API.",
  categories: ["AI", "Developer Tools"],
  homepageUrl: "https://kunavo.com",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Kunavo API key",
      placeholder: "Paste your API key without the Bearer prefix",
      description:
        "Create a key under API keys in the Kunavo dashboard. Setup uses GET /v1/balance and keeps only the key ID and name in the profile. Chat requests use prepaid credit. See https://kunavo.com/docs/authentication#api-keys for spending limits and IP restrictions.",
      extraFields: [],
    },
  ],
  actions: kunavoActions,
};
