import type { ProviderDefinition } from "../../core/types.ts";

import { socialtapActions } from "./actions.ts";

const service = "socialtap";

export const provider: ProviderDefinition = {
  service,
  displayName: "SocialTap",
  description:
    "Read public social media data in one schema: profiles, posts, comments, transcripts and ads from TikTok, Instagram, YouTube, Facebook, X, Reddit, LinkedIn, Threads and more.",
  categories: ["Social", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "st_live_...",
      description:
        "SocialTap API key sent with the x-api-key header. Sign up at https://socialtap.dev/signup/?ref=oss-open-connector and create a key in the dashboard under API keys.",
    },
  ],
  homepageUrl: "https://socialtap.dev/?ref=oss-open-connector",
  actions: socialtapActions,
};
