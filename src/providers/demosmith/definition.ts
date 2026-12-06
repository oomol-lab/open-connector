import type { ProviderDefinition } from "../../core/types.ts";

import { demosmithActions } from "./actions.ts";
import { snapshot } from "./trigger-on-demo-event.definition.ts";
import { triggerPermissions } from "./trigger-permissions.ts";

const service = "demosmith";

/**
 * Demosmith provider backed by the public Demosmith REST API, which records
 * narrated product demo videos of web apps.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Demosmith",
  description:
    "Turn a web app URL and a plain-language task into a narrated demo video, follow its progress, and get notified when demos finish or need an answer.",
  categories: ["AI", "Design & Media", "Marketing"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "dsk_live_...",
      description:
        "Demosmith API key sent as a Bearer token. Owners and admins of a paid plan create keys on the Developers page: https://app.demosmith.ai/developers. A key acts as its creator and uses that plan's AI minutes.",
    },
  ],
  homepageUrl: "https://demosmith.ai",
  actions: demosmithActions,
  triggers: [snapshot],
  triggerPermissions,
};
