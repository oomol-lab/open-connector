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
      label: "Google AI Studio API Key",
      placeholder: "AIza...",
      description: "Create a Google Gemini API key at https://aistudio.google.com/apikey.",
    },
  ],
  homepageUrl: "https://aistudio.google.com",
  actions: geminiOmniFlashActions,
};
