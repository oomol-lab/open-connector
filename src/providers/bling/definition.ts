import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "bling",
  displayName: "Bling",
  categories: ["Finance", "Productivity"],
  homepageUrl: "https://www.bling.com.br",
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://bling.com.br/Api/v3/oauth/authorize",
      tokenUrl: "https://api.bling.com.br/Api/v3/oauth/token",
      scopes: [],
      tokenEndpointAuthMethod: "client_secret_basic",
      authorizationRequestFields: { redirectUri: false, scope: false },
    },
  ],
  actions,
};
