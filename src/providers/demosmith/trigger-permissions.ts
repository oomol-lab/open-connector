import type { TriggerPermission } from "../../triggers/metadata.ts";

export const triggerPermissions: TriggerPermission[] = [
  {
    id: "demosmith.on_demo_event",
    name: "Demo Event",
    description: "Polls the organization's Demosmith demos for completed, failed, canceled or input-required demos.",
    providerPermissions: [],
    instructions:
      "Use a Demosmith API key from a paid plan. Events arrive within one polling interval of the status change; video links in an event expire after 2 hours, so call get_demo for fresh ones.",
  },
];
