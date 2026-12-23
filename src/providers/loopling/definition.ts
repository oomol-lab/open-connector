import type { ProviderDefinition } from "../../core/types.ts";

import { looplingActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "loopling",
  displayName: "loopling",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "lpl_...",
      description:
        "loopling API key sent with the Authorization Bearer header. Create or manage keys at https://loopling.ai/developers/keys. Videos are charged to the balance behind the key.",
    },
  ],
  homepageUrl: "https://loopling.ai/developers",
  actions: looplingActions,
};
