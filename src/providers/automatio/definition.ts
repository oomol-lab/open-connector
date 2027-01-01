import type { ProviderDefinition } from "../../core/types.ts";

import { automatioActions } from "./actions.ts";

/** Automatio: web search, page text and screenshots, and tasks that an AI agent works on in the background. */
export const provider: ProviderDefinition = {
  service: "automatio",
  displayName: "Automatio",
  description: "Search the web, read and capture pages, and hand tasks to an AI agent with the Automatio API.",
  categories: ["AI", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "aut_...",
      description:
        'Create a key at https://automatio.ai/integrations?tab=api-keys. The task actions need a key with "Agent runs" on. Calls spend the credits of the account that owns the key, within the budget set on the key.',
    },
  ],
  homepageUrl: "https://automatio.ai",
  actions: automatioActions,
};
