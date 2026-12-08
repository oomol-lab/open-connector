import type { ProviderDefinition } from "../../core/types.ts";

import { geoevalActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "geoeval",
  displayName: "GeoEval",
  description: "Capture AI answers, citations, products and recordings across AI platforms",
  homepageUrl: "https://geoeval.com",
  categories: ["AI", "Marketing", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "geo_live_...",
      description:
        "Create a production API key at https://console.geoeval.com/api-keys. Enter the API key, not the callback signing secret.",
    },
  ],
  actions: geoevalActions,
};
