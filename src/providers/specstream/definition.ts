import type { ProviderDefinition } from "../../core/types.ts";

import { specstreamActions } from "./actions.ts";

const service = "specstream";

export const provider: ProviderDefinition = {
  service,
  displayName: "SpecStream",
  categories: ["AI", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "SPECSTREAM_API_KEY",
      description:
        "SpecStream API key used with the Authorization: Bearer <apiKey> header. Create one under Agents and API keys in the SpecStream workspace: https://specstream.ai/workspace/keys.",
    },
  ],
  homepageUrl: "https://specstream.ai",
  actions: specstreamActions,
};
