import type { ProviderDefinition } from "../../core/types.ts";

import { flatkeyActions } from "./actions.ts";

/** Flatkey video generation: one key for Seedance, Kling, Wan, HappyWan, MiniMax, Magi, and Grok video models. */
export const provider: ProviderDefinition = {
  service: "flatkey",
  displayName: "Flatkey",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-...",
      description:
        "Create an API key at https://console.flatkey.ai/keys. Requests use Bearer authentication, and videos are paid from the account's prepaid balance.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://flatkey.ai",
  actions: flatkeyActions,
};
