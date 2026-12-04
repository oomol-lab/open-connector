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
        "IP2Proxy Web Service API key passed with the key query parameter. You can view or create a key in the IP2Location.io dashboard: https://www.ip2location.io/dashboard. The official product page documents the current signup status: https://www.ip2location.com/web-service/ip2proxy",
    },
  ],
  homepageUrl: "https://www.ip2location.com/web-service/ip2proxy",
  actions: ip2proxyActions,
};
