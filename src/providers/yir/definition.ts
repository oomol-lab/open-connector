import type { ProviderDefinition } from "../../core/types.ts";

import { yirActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "yir",
  displayName: "Yir",
  categories: ["AI", "Design & Media", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "YIR_API_KEY",
      description:
        "Yir API key sent with the Authorization Bearer header. Create or manage keys in the Yir console: https://yir.ai/console/api-keys",
    },
  ],
  homepageUrl: "https://yir.ai",
  actions: yirActions,
};
