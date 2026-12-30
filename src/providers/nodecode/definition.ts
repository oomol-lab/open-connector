import type { ProviderDefinition } from "../../core/types.ts";

import { nodecodeActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "nodecode",
  displayName: "Nodecode",
  categories: ["AI", "Design & Media", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-nc-...",
      description:
        "Nodecode API key sent with the Authorization Bearer header. Calls are billed to the account's plan or balance. Create a key: https://nodecode.ai/account/keys",
    },
  ],
  homepageUrl: "https://nodecode.ai",
  actions: nodecodeActions,
};
