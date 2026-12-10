import type { ProviderDefinition } from "../../core/types.ts";

import { igamingToolsActions } from "./actions.ts";

/** iGaming Tools: a data API for online slot games, their studios, regulators, and industry news. */
export const provider: ProviderDefinition = {
  service: "igaming_tools",
  displayName: "iGaming Tools",
  categories: ["Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "IGAMING_TOOLS_API_KEY",
      description:
        "iGaming Tools API key sent as `Authorization: Token <key>`. Create an account at https://i-gaming.tools/account/ and issue a key there; it is shown once, at creation.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://i-gaming.tools/",
  actions: igamingToolsActions,
};
