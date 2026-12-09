import type { ProviderDefinition } from "../../core/types.ts";

import { darkeyeActions } from "./actions.ts";

/** DarkEye threat-intelligence lookups across its HaveIBeenRansom and Breach House products, one API key per product. */
export const provider: ProviderDefinition = {
  service: "darkeye",
  displayName: "DarkEye",
  description:
    "Look up an email address or a domain in DarkEye's HaveIBeenRansom and Breach House APIs: ransomware leak site listings, data breaches, leaked lead lists and stealer logs. Each product has its own optional API key, and every record says which product and category it came from.",
  categories: ["Security", "Data"],
  authTypes: ["custom_credential"],
  auth: [
    {
      type: "custom_credential",
      description: "Add the key of each DarkEye product you use. At least one key is required.",
      fields: [
        {
          key: "hibrApiKey",
          label: "HaveIBeenRansom API Key",
          inputType: "password",
          required: false,
          secret: true,
          placeholder: "HIBR_API_KEY",
          description:
            "HaveIBeenRansom API token, sent as a Bearer token. Copy it from your HaveIBeenRansom profile. API reference: https://haveibeenransom.com/howapi.",
        },
        {
          key: "breachHouseApiKey",
          label: "Breach House API Key",
          inputType: "password",
          required: false,
          secret: true,
          placeholder: "BREACH_HOUSE_API_KEY",
          description:
            "Breach House API token, sent as a Bearer token. Create it in your Breach House customer panel: https://breach.house.",
        },
      ],
    },
  ],
  homepageUrl: "https://darkeye.io",
  actions: darkeyeActions,
};
