import type { ProviderDefinition } from "../../core/types.ts";

import { atlaraActions } from "./actions.ts";

/** Atlara's local-first, OpenAI-compatible API: one key for open models (DeepSeek, GLM, Qwen) and Claude, GPT and Gemini. */
export const provider: ProviderDefinition = {
  service: "atlara",
  displayName: "Atlara",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://cloud.atlara.ai. Requests use Bearer authentication; inference is billed per token from the account's credit balance.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://atlara.ai",
  actions: atlaraActions,
};
