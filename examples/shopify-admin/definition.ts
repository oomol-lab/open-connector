import type { ProviderDefinition } from "../../src/core/types.ts";
import type { CustomProvider } from "../../src/provider.ts";

import { provider as shopify } from "../../src/providers/shopify/definition.ts";

// Preserve existing local connection and reader IDs while sharing upstream Shopify schemas.
export const provider: ProviderDefinition = {
  ...shopify,
  service: "shopify_admin",
  displayName: "Shopify Admin",
  authTypes: ["api_key"],
  auth: shopify.auth
    .filter((auth) => auth.type === "api_key")
    .map((auth) => ({
      ...auth,
      label: "Admin API access token or client ID",
      description: "For a Dev Dashboard app, enter its client ID here and provide the client secret below.",
      extraFields: [
        ...(auth.extraFields ?? []),
        {
          key: "clientSecret",
          label: "Client secret",
          inputType: "password",
          secret: true,
          required: false,
          description: "Leave blank for a static Admin API token.",
        },
      ],
    })),
  actions: shopify.actions.map((action) => ({
    ...action,
    id: `shopify_admin.${action.name}`,
    service: "shopify_admin",
    followUpActions: action.followUpActions?.map((id) => id.replace(/^shopify\./u, "shopify_admin.")),
  })),
  triggers: [],
  triggerPermissions: undefined,
};

/** Opt in from an embedded host while keeping the default Shopify catalog unchanged. */
export const shopifyAdmin: CustomProvider = {
  definition: provider,
  load: () => import("./executors.ts"),
};
