import type { ProviderDefinition } from "../../core/types.ts";

import { vobizActions } from "./actions.ts";

const service = "vobiz";

export const provider: ProviderDefinition = {
  service,
  displayName: "Vobiz",
  categories: ["Communication"],
  authTypes: ["custom_credential"],
  auth: [
    {
      type: "custom_credential",
      fields: [
        {
          key: "authId",
          label: "Auth ID",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "MA_XXXXXXXX",
          description:
            "Vobiz account Auth ID, sent as the X-Auth-ID header and used as the account identifier in API paths. Find it on the dashboard of https://console.vobiz.ai.",
        },
        {
          key: "authToken",
          label: "Auth Token",
          inputType: "password",
          required: true,
          secret: true,
          placeholder: "your_auth_token",
          description:
            "Vobiz account Auth Token, sent as the X-Auth-Token header. Find or regenerate it on the dashboard of https://console.vobiz.ai.",
        },
      ],
    },
  ],
  homepageUrl: "https://www.vobiz.ai",
  actions: vobizActions,
};
