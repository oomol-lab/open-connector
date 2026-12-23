import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "mercado_livre",
  displayName: "Mercado Livre",
  homepageUrl: "https://www.mercadolivre.com.br/",
  description: "Manage listings, orders, shipments and buyer questions.",
  categories: ["Commerce"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://auth.mercadolivre.com.br/authorization",
      tokenUrl: "https://api.mercadolibre.com/oauth/token",
      scopes: [],
      authorizationRequestFields: { scope: false },
      tokenEndpointAuthMethod: "client_secret_post",
      pkce: { method: "S256" },
      clientSetup: {
        docsUrl: "https://developers.mercadolivre.com.br/en_us/authentication-and-authorization",
        steps: [
          "Register a seller app in DevCenter, enable PKCE and grant the required permissions including offline access.",
          "Register the callback URL and enter the client ID and client secret.",
        ],
      },
    },
  ],
  actions,
};
