import type { ProviderDefinition } from "../../core/types.ts";

import { geminiOmniFlashActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "gemini_omni_flash",
  displayName: "Gemini Omni Flash",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "fal.ai API Key",
      placeholder: "your-fal-api-key",
      description:
        "fal.ai API key used with Authorization: Key for Google Gemini Omni Flash 1.2 endpoints. Create one at https://fal.ai/dashboard/keys.",
    },
  ],
  homepageUrl: "https://fal.ai/models/google/gemini-omni-flash/v1.2/text-to-video",
  actions: geminiOmniFlashActions,
};
