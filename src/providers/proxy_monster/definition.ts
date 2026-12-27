import type { ProviderDefinition } from "../../core/types.ts";

import { proxyMonsterActions } from "./actions.ts";

const service = "proxy_monster";

export const provider: ProviderDefinition = {
  service,
  displayName: "proxy.monster",
  categories: ["Developer Tools", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Token",
      placeholder: "pm_live_...",
      description:
        "proxy.monster API token sent as a Bearer token. Create one in the dashboard at https://dashboard.proxy.monster/developers. The read scope covers every action.",
    },
  ],
  homepageUrl: "https://proxy.monster",
  actions: proxyMonsterActions,
};
