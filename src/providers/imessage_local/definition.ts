import type { ProviderDefinition } from "../../core/types.ts";

import { imessageLocalActions } from "./actions.ts";

/** Requires a macOS Node.js host and the separately installed imsg CLI. */
export const nodeOnly = true;

export const provider: ProviderDefinition = {
  service: "imessage_local",
  displayName: "iMessage (Local Read-Only)",
  description:
    "Read messages, reactions and locally available attachments from a deployment-configured Messages database through imsg.",
  categories: ["Communication"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://github.com/openclaw/imsg",
  actions: imessageLocalActions,
};
