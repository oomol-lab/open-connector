import type { ProviderDefinition } from "../../core/types.ts";

import { taskadeActions } from "./actions.ts";

const service = "taskade";

export const provider: ProviderDefinition = {
  service,
  displayName: "Taskade",
  categories: ["Productivity", "AI"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "Personal Access Token",
      placeholder: "TASKADE_PERSONAL_ACCESS_TOKEN",
      description:
        "Taskade personal access token, sent as Authorization: Bearer <token>. Create one in Taskade under Settings > API: https://www.taskade.com/settings/api.",
    },
  ],
  homepageUrl: "https://www.taskade.com",
  actions: taskadeActions,
};
