import type { ProviderDefinition } from "../../core/types.ts";

import { haryaiActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "haryai",
  displayName: "HaryAI",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-...",
      description:
        "HaryAI API key sent with the Authorization Bearer header. Create a key in the dashboard: https://haryai.com/en/dashboard. HaryAI is a third-party gateway; videos and images are paid from the account's prepaid balance.",
    },
  ],
  homepageUrl: "https://haryai.com/en",
  actions: haryaiActions,
};
