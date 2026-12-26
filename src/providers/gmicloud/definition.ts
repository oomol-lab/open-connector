import type { ProviderDefinition } from "../../core/types.ts";

import { gmicloudActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "gmicloud",
  displayName: "GMI Cloud",
  categories: ["AI", "Design & Media", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "GMI Cloud inference API key sent with the Authorization Bearer header. Create a key in API Key Management: https://console.gmicloud.ai/user-setting/api-keys",
    },
  ],
  homepageUrl: "https://www.gmicloud.ai",
  actions: gmicloudActions,
};
