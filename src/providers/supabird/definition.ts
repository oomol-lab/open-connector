import type { ProviderDefinition } from "../../core/types.ts";

import { supabirdActions } from "./actions.ts";

/** SupaBird: drafting and scheduling social posts on the accounts a user connected in the SupaBird app. */
export const provider: ProviderDefinition = {
  service: "supabird",
  displayName: "SupaBird",
  description:
    "Save drafts and schedule posts on X, LinkedIn, Threads, Bluesky, Instagram, and TikTok, and read scheduled, published, and draft posts through SupaBird.",
  categories: ["Social", "Marketing"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sb_live_...",
      description:
        "Create an API key in SupaBird at https://x.supabird.io under Profile > API & Apps. SupaBird is a paid app with a free trial, and API calls need a Pro or trial account.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://supabird.io",
  iconUrl: "https://supabird.io/icon.png",
  actions: supabirdActions,
};
