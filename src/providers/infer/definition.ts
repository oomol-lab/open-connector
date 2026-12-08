import type { ProviderDefinition } from "../../core/types.ts";

import { inferActions } from "./actions.ts";

/** Infer's OpenAI-compatible API: one prepaid key for GPT, Claude, Gemini and Grok models, on discounted routes or Official API routes. */
export const provider: ProviderDefinition = {
  service: "infer",
  displayName: "Infer",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://infer.flow7.org/app#/keys. Requests use Bearer authentication; inference is billed per token from a prepaid wallet.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://infer.flow7.org",
  actions: inferActions,
};
