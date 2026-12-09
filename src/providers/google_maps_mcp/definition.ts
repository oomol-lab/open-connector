import type { ProviderDefinition } from "../../core/types.ts";

import { googleMapsMcpActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "google_maps_mcp",
  displayName: "Google Maps MCP",
  categories: ["Location", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "GOOGLE_MAPS_API_KEY",
      description:
        "Create a Google Maps Platform API key at https://console.cloud.google.com/apis/credentials and enable Maps Experience agent tools: https://developers.google.com/maps/ai/maps-experience-agent-tools . Google bills your Cloud project for usage. Connecting performs a no-charge place resolution request.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://mapsplatform.google.com/",
  actions: googleMapsMcpActions,
};
