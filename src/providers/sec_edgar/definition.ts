import type { ProviderDefinition } from "../../core/types.ts";

import { secEdgarActions } from "./actions.ts";

export const provider: ProviderDefinition = {
  service: "sec_edgar",
  displayName: "SEC EDGAR",
  categories: ["Finance", "Data"],
  authTypes: ["custom_credential"],
  auth: [
    {
      type: "custom_credential",
      fields: [
        {
          key: "name",
          label: "Company or Contact Name",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "Example Company",
          description:
            "Your own name or company. The SEC needs no account or key but asks every automated tool to say who is using it. See https://www.sec.gov/os/accessing-edgar-data.",
        },
        {
          key: "email",
          label: "Contact Email",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "admin@example.com",
          description: "Sent to the SEC together with the name in the User-Agent header of each request.",
        },
      ],
    },
  ],
  homepageUrl: "https://www.sec.gov/search-filings",
  actions: secEdgarActions,
};
