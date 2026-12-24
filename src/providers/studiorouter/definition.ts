import type { ProviderDefinition } from "../../core/types.ts";

import { studiorouterActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "studiorouter",
  displayName: "Studio Router",
  categories: ["AI", "Design & Media", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sr_live_...",
      description:
        "Studio Router API key sent with the Authorization Bearer header. Create a key, optionally with a spending limit, in the dashboard: https://studiorouter.com/dashboard",
    },
  ],
  homepageUrl: "https://studiorouter.com",
  actions: studiorouterActions,
};
