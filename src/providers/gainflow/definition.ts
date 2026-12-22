import type { ProviderDefinition } from "../../core/types.ts";

import { gainflowActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "gainflow",
  displayName: "Gainflow",
  description: "Read web pages, look up company brands and watch pages for changes.",
  homepageUrl: "https://gainflow.ai",
  categories: ["Data", "AI"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "gf_live_...",
      description: "Create an API key at https://app.gainflow.ai/api-keys. Actions spend credits from that account.",
      extraFields: [],
    },
  ],
  actions: gainflowActions,
};
