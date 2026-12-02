import type { ProviderDefinition } from "../../core/types.ts";

import { suitedashActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "suitedash",
  displayName: "SuiteDash",
  categories: ["Productivity"],
  homepageUrl: "https://suitedash.com/",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Secret Key",
      description:
        "Create a Secret Key in SuiteDash under Integrations > Secure API and paste it here: https://help.suitedash.com/article/550-secure-api. Each request counts toward your plan's monthly API quota.",
      extraFields: [
        {
          key: "publicId",
          label: "Public ID",
          required: true,
          secret: false,
          description:
            "Copy the Public ID from SuiteDash Integrations > Secure API: https://help.suitedash.com/article/550-secure-api.",
          inputType: "text",
        },
      ],
    },
  ],
  actions: suitedashActions,
};
