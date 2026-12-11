import type { ProviderDefinition } from "../../core/types.ts";

import { meshyActions } from "./actions.ts";

const service = "meshy";

export const provider: ProviderDefinition = {
  service,
  displayName: "Meshy",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Meshy API Key",
      placeholder: "msy_...",
      description:
        "Meshy API key sent as Authorization: Bearer <apiKey>. Create one at https://www.meshy.ai/developers/keys.",
    },
  ],
  homepageUrl: "https://www.meshy.ai",
  actions: meshyActions,
};
