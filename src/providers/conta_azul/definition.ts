import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "conta_azul",
  displayName: "Conta Azul",
  categories: ["Finance", "Productivity"],
  homepageUrl: "https://contaazul.com",
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://login.contaazul.com/",
      tokenUrl: "https://api-v2.contaazul.com/oauth/token",
      scopes: ["openid", "profile", "aws.cognito.signin.user.admin"],
      tokenEndpointAuthMethod: "client_secret_basic",
    },
  ],
  actions,
};
