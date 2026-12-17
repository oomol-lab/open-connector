import type { ProviderDefinition } from "../../core/types.ts";

import { hopscotchActions } from "./actions.ts";

/** Hopscotch's OpenAI-compatible LLM router API. */
export const provider: ProviderDefinition = {
  service: "hopscotch",
  displayName: "Hopscotch",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      description:
        "Create an API key at https://platform.hopscotchlabs.ai/keys. Requests use Bearer authentication; model IDs are pinned as provider/model, such as z-ai/glm-5.3.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://hopscotchlabs.ai",
  actions: hopscotchActions,
};
