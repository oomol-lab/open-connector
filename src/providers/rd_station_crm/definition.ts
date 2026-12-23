import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "rd_station_crm",
  displayName: "RD Station CRM",
  homepageUrl: "https://www.rdstation.com/produtos/crm/",
  description: "Manage contacts, deals, organizations and tasks in RD Station CRM v2.",
  categories: ["Productivity"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://accounts.rdstation.com/oauth/authorize",
      tokenUrl: "https://api.rd.services/oauth2/token",
      scopes: [],
      tokenEndpointAuthMethod: "client_secret_post",
      clientSetup: {
        docsUrl: "https://developers.rdstation.com/reference/crm-v2-authentication-step-1",
        steps: [
          "Register an application for RD Station CRM and configure its permissions.",
          "Register the callback URL and enter the client ID and client secret.",
        ],
      },
    },
  ],
  actions,
};
