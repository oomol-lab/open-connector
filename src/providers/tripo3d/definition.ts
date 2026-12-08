import type { ProviderDefinition } from "../../core/types.ts";

import { tripo3dActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "tripo3d",
  displayName: "Tripo3D",
  categories: ["AI", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Tripo API Key",
      placeholder: "tsk_...",
      description: "Create a Tripo API key at https://developers.tripo3d.ai/en/keys.",
    },
  ],
  homepageUrl: "https://www.tripo3d.ai",
  actions: tripo3dActions,
};
