import type { ProviderDefinition } from "../../core/types.ts";

import { bf16Actions } from "./actions.ts";

/** bf16.ai's OpenAI-compatible LLM API for open-weight models and smart routers with Zero Data Retention on inference prompts and completions. */
export const provider: ProviderDefinition = {
  service: "bf16",
  displayName: "bf16.ai",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-bf16-v1-...",
      description:
        "Create an API key at https://bf16.ai/dashboard/keys. Requests use Bearer authentication; inference is billed per token from the account's prepaid balance with Zero Data Retention on inference prompts and completions.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://bf16.ai",
  actions: bf16Actions,
};
