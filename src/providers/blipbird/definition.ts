import type { ProviderDefinition } from "../../core/types.ts";

import { blipbirdActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "blipbird",
  displayName: "Blipbird",
  homepageUrl: "https://blipbird.com",
  categories: ["Social", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "BLIPBIRD_API_KEY",
      description:
        "Create a Blipbird key at https://blipbird.com/dashboard/keys. Test keys return sample data. Live reads are billed per result.",
    },
  ],
  actions: blipbirdActions,
};
