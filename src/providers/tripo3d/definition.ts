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
      label: "fal.ai API Key",
      placeholder: "your-fal-api-key",
      description:
        "fal.ai API key used with Authorization: Key for Tripo3D endpoints. Create one at https://fal.ai/dashboard/keys.",
    },
  ],
  homepageUrl: "https://fal.ai/models/tripo3d/h3.5/text-to-3d",
  actions: tripo3dActions,
};
