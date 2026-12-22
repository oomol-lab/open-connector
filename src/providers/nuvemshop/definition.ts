import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";
const apps = "https://www.nuvemshop.com.br/apps";
export const provider: ProviderDefinition = {
  service: "nuvemshop",
  displayName: "Nuvemshop",
  description: "Manage products, inventory, customers, orders and fulfillment in Nuvemshop and Tiendanube stores.",
  homepageUrl: "https://www.nuvemshop.com.br",
  iconUrl: "https://app-insti-cdn.nuvemshop.com.br/site/dist/images/favicon.ico?v=df6fd96",
  categories: ["Marketing", "Data"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: apps,
      tokenUrl: apps + "/authorize/token",
      scopes: [],
      tokenEndpointAuthMethod: "client_secret_post",
      tokenRequestFormat: "json",
      authorizationRequestFields: { clientId: false, redirectUri: false, responseType: false, scope: false },
      tokenRequestFields: { redirectUri: false },
      clientSetup: {
        docsUrl: "https://nuvemshop.dev/en-US/api/authentication",
        steps: [
          "Create an app in the Partners Portal.",
          "Configure the redirect URL, privacy webhooks and permissions in the portal.",
          "Enter the numeric app ID and client secret.",
          "Reinstall the app after changing permissions.",
        ],
      },
    },
  ],
  actions,
};
