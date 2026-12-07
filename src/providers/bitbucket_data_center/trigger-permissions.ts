import type { TriggerPermission } from "../../triggers/metadata.ts";

export const triggerPermissions: readonly TriggerPermission[] = [
  {
    id: "bitbucket_data_center.on_repo_event",
    name: "Repository Event",
    description: "Manages a signed Bitbucket Data Center repository webhook and receives selected events.",
    providerPermissions: ["REPO_ADMIN"],
    instructions:
      "Use a connection with admin permission on the target repository. The Bitbucket instance must be able to reach the webhook URL.",
  },
];
