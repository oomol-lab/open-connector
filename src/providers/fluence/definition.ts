import type { ProviderDefinition } from "../../core/types.ts";

import { fluenceActions } from "./actions.ts";

/** Fluence's OpenAI-compatible inference API. */
export const provider: ProviderDefinition = {
  service: "fluence",
  displayName: "Fluence",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://inference.fluence.cloud. Requests use Bearer authentication; inference is billed per token.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://inference.fluence.cloud",
  actions: fluenceActions,
};
