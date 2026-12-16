import type { ProviderDefinition } from "../../core/types.ts";

import { vaultActions } from "./actions.ts";

const service = "vault";

/**
 * Built-in Cloudflare-hosted encrypted Key Store (`vault`) with strict `personal` vs `work`
 * scope isolation and optional Infisical / Doppler Cloud upstream adapters.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Vault",
  description:
    "Cloudflare-hosted AES-256-GCM encrypted key store with strict personal vs work isolation and optional Infisical or Doppler Cloud upstream adapters.",
  categories: ["Developer Tools", "Security"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  actions: vaultActions,
};
