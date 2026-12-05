import type { ProviderDefinition } from "../../core/types.ts";

import { foursquareActions } from "./actions.ts";

const service = "foursquare";

/**
 * Foursquare Places API provider.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Foursquare",
  categories: ["Location", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "FSQ_API_KEY",
      description:
        "Foursquare Service API key sent as an Authorization: Bearer header. Generate or revoke it from your project API settings: https://docs.foursquare.com/developer/docs/manage-service-api-keys",
    },
  ],
  homepageUrl: "https://foursquare.com",
  actions: foursquareActions,
};
