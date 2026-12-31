import type { ProviderDefinition } from "../../core/types.ts";

import { rizamoActions } from "./actions.ts";

const service = "rizamo";

export const provider: ProviderDefinition = {
  service,
  displayName: "Rizamo",
  description:
    "Draft, check, schedule and publish posts to Instagram, Facebook, TikTok, Threads, LinkedIn, YouTube, Google Business Profile, X, Pinterest, Bluesky, Telegram, Discord, Mastodon and Slack, then follow each account's delivery and results.",
  categories: ["Social", "Marketing"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "rz_live_...",
      description:
        "Rizamo API key sent in the Authorization Bearer header. Create one in the Rizamo app under Developers. It needs the accounts:read scope to connect, plus the scopes of the actions you use: https://docs.rizamo.com/authentication",
    },
  ],
  homepageUrl: "https://rizamo.com",
  actions: rizamoActions,
};
