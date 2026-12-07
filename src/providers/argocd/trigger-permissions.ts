import type { TriggerPermission } from "../../triggers/metadata.ts";

export const triggerPermissions: TriggerPermission[] = [
  {
    id: "argocd.on_application_event",
    name: "Application Event",
    description: "Polls Argo CD applications for finished syncs and health changes.",
    providerPermissions: ["applications:get"],
    instructions:
      "Use an Argo CD token with the `applications, get` permission. Only applications the token can see are reported, within one polling interval of the change.",
  },
];
