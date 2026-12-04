import type { ProviderDefinition } from "../../core/types.ts";

import { ip2proxyActions } from "./actions.ts";

const service = "ip2proxy";

/**
 * IP2Proxy provider backed by the public IP2Proxy Web Service.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "IP2Proxy",
  categories: ["Security", "Location", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "IP2PROXY_API_KEY",
      description:
        "Create or view your API key in the IP2Location.io dashboard: https://www.ip2location.io/dashboard. The key is sent using the key query parameter.",
    },
  ],
  homepageUrl: "https://www.ip2location.com/web-service/ip2proxy",
  actions: ip2proxyActions,
};
