import type { ProviderDefinition } from "../../core/types.ts";

import { watchcronActions } from "./actions.ts";

/** WatchCron: alerts when a scheduled job does not report in, plus uptime monitoring. */
export const provider: ProviderDefinition = {
  service: "watchcron",
  displayName: "WatchCron",
  description:
    "Monitor cron jobs, backups and scheduled scripts with WatchCron, watch the uptime of web pages, and see what is late or down.",
  categories: ["Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "WATCHCRON_API_KEY",
      description:
        "Create a key in the WatchCron dashboard (https://watchcron.com) under Project Settings > API Keys. Each key belongs to one project, and only that project's checks and monitors are visible. A read-only key can list and read; creating and pausing need a key with write access. The REST API needs the Starter plan or higher.",
    },
  ],
  homepageUrl: "https://watchcron.com",
  actions: watchcronActions,
};
