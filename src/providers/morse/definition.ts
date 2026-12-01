import type { ProviderDefinition } from "../../core/types.ts";

import { morseActions } from "./actions.ts";

/** Morse is a private inference API: one OpenAI-compatible API key for open-weight models such as DeepSeek, GLM, Qwen, Kimi and Gemma, with zero data retention on every model. */
export const provider: ProviderDefinition = {
  service: "morse",
  displayName: "Morse",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description: "Create an API key at https://console.trymorse.ai.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://trymorse.ai/inference",
  actions: morseActions,
};
