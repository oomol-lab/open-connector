import type { ProviderDefinition } from "../../core/types.ts";

import { impactRelayActions } from "./actions.ts";

/** Impact Relay's OpenAI-compatible multi-model API. */
export const provider: ProviderDefinition = {
  service: "impact_relay",
  displayName: "Impact Relay",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-imp-...",
      description:
        "Create an API key at https://impact-relay.com/api-keys. Requests use Bearer authentication; inference is billed per token, except for models Impact Relay lists at zero price.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://impact-relay.com",
  actions: impactRelayActions,
};
