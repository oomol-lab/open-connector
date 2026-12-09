import type { ProviderDefinition } from "../../core/types.ts";

import { flooActions } from "./actions.ts";

const service = "floo";

/**
 * Floo provider backed by the public Floo HTTP API.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Floo",
  categories: ["Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "floo_...",
      description:
        "Floo API key used as a Bearer token. Floo builds and runs production web apps with your agent: hosting, Postgres, auth, scheduled jobs and storage, managed through its API. Create a key under API keys at https://app.getfloo.com/settings.",
    },
  ],
  homepageUrl: "https://getfloo.com",
  actions: flooActions,
};
