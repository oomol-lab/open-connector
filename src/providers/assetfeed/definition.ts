import type { ProviderDefinition } from "../../core/types.ts";

import { assetfeedActions } from "./actions.ts";

const service = "assetfeed";

export const provider: ProviderDefinition = {
  service,
  displayName: "AssetFeed",
  description: "Estimate how much of an English text reads as AI-written, with per-segment scores.",
  categories: ["AI"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "YOUR_ASSETFEED_API_KEY",
      description:
        "AssetFeed API key sent as a Bearer token. Create one at https://assetfeed.com/api-keys?utm_source=oomol-lab-open-connector&utm_medium=integration. Plans and limits: https://assetfeed.com/pricing?utm_source=oomol-lab-open-connector&utm_medium=integration.",
    },
  ],
  homepageUrl: "https://assetfeed.com/ai-content-detector?utm_source=oomol-lab-open-connector&utm_medium=integration",
  iconUrl: "https://assetfeed.com/favicon.ico",
  actions: assetfeedActions,
};
