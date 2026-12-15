import type { ProviderDefinition } from "../../core/types.ts";

import { ruapiActions } from "./actions.ts";

/** RuAPI's OpenAI-compatible API: one key for Claude, GPT, Gemini, DeepSeek and Qwen models. */
export const provider: ProviderDefinition = {
  service: "ruapi",
  displayName: "RuAPI",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://www.ruapi.ai/console/token?lng=en. Requests use Bearer authentication; inference is billed per token from the account balance.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://www.ruapi.ai",
  actions: ruapiActions,
};
