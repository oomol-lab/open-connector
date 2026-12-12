import type { ProviderDefinition } from "../../core/types.ts";

import { airubActions } from "./actions.ts";

/** airub's OpenAI-compatible API, available from Russia: one key for GPT, Claude, Gemini and Grok models. */
export const provider: ProviderDefinition = {
  service: "airub",
  displayName: "airub",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://airub.ru/cabinet/keys. Requests use Bearer authentication; inference is billed per token from the account balance.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://airub.ru",
  actions: airubActions,
};
