import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";

const issuer = "https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect";
export const provider: ProviderDefinition = {
  service: "olist_tiny",
  displayName: "Olist Tiny",
  description: "Manage products, inventory, sales, customer relationships and payments in Olist ERP.",
  homepageUrl: "https://olist.com/sistema-erp/",
  iconUrl: "https://olist.com/apple-touch-icon.png",
  categories: ["Finance", "Productivity"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: issuer + "/auth",
      tokenUrl: issuer + "/token",
      revocationUrl: issuer + "/revoke",
      scopes: ["openid"],
      requiredScopes: ["openid"],
      tokenEndpointAuthMethod: "client_secret_post",
      clientSetup: {
        docsUrl: "https://api-docs.erp.olist.com/documentacao/comecando/criando-um-aplicativo",
        steps: [
          "Create an application in the seller's Olist ERP account.",
          "Register the redirect URL and select the permissions your workflows need.",
          "Enter the client ID and client secret from the application.",
        ],
      },
    },
  ],
  actions,
};
