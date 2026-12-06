import type { ProviderDefinition } from "../../core/types.ts";

import { limrunActions } from "./actions.ts";

const service = "limrun";

/**
 * Limrun provider backed by the public control-plane REST API.
 *
 * It manages cloud devices and build sandboxes, their assets, snapshots and usage. Driving a
 * running device is a streaming protocol; the `limrun_mcp` provider covers that surface.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Limrun",
  description:
    "Create and manage cloud iOS simulators, Android emulators, macOS virtual machines and build sandboxes, with their app assets, snapshots, secrets and usage.",
  categories: ["Developer Tools", "Infrastructure"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "lim_...",
      description:
        "Limrun API key sent as an Authorization: Bearer header. Create one in the Limrun console under Settings > API Keys: https://console.limrun.com. Instances the key creates are billed to its organization until they terminate.",
    },
  ],
  homepageUrl: "https://limrun.com",
  actions: limrunActions,
};
