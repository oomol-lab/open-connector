import type { ProviderDefinition } from "../../core/types.ts";

import { lazadaActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "lazada",
  displayName: "Lazada",
  categories: ["Cross-border E-commerce"],
  homepageUrl: "https://www.lazada.com/",
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://auth.lazada.com/oauth/authorize",
      authorizationParams: { force_auth: "true" },
      tokenUrl: "https://auth.lazada.com/rest/auth/token/create",
      tokenEndpointAuthMethod: "client_secret_post",
      scopes: [],
      clientConfigFields: [
        {
          key: "country",
          label: "Default marketplace country",
          description:
            "Enter your Lazada Open Platform App Key as Client ID and App Secret as Client Secret from https://open.lazada.com/. Choose SG, MY, TH, VN, ID, or PH; cross-border accounts can override country per action.",
          location: "extra",
          inputType: "text",
          required: false,
          secret: false,
          defaultValue: "SG",
          placeholder: "SG",
        },
      ],
    },
  ],
  actions: lazadaActions,
};
