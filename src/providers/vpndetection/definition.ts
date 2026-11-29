import type { ProviderDefinition } from "../../core/types.ts";

import { actions } from "./actions.ts";

/**
 * VPNDetection IP API: VPN, Tor and relay flags with no key (https://vpndetection.io/terms#no-key,
 * https://vpndetection.io/privacy), and more fields with an optional key, as its plan allows.
 */
export const provider: ProviderDefinition = {
  service: "vpndetection",
  displayName: "VPNDetection",
  categories: ["Security", "Data"],
  authTypes: ["no_auth", "api_key"],
  auth: [
    { type: "no_auth" },
    {
      type: "api_key",
      label: "API Key",
      placeholder: "VPNDETECTION_API_KEY",
      description:
        "Optional VPNDetection API key sent as a Bearer token. Lookups work without a key; a key adds the proxy, hosting and CDN flags and the VPN's provider, as its plan allows (https://vpndetection.io/pricing). Create a free one at https://app.vpndetection.io.",
    },
  ],
  homepageUrl: "https://vpndetection.io",
  actions,
};
