import type { ProviderDefinition } from "../../core/types.ts";

import { transcriptfetchActions } from "./actions.ts";

const service = "transcriptfetch";

export const provider: ProviderDefinition = {
  service,
  displayName: "TranscriptFetch",
  description:
    "Get transcripts of YouTube, TikTok and Instagram videos and direct media files, and list or search the videos to read: a channel's uploads, a playlist, or a keyword search.",
  categories: ["Social", "Data"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "tf_live_...",
      description:
        "TranscriptFetch API key sent as a bearer token. Sign up at https://transcriptfetch.com and create a key in the dashboard. Documentation: https://transcriptfetch.com/docs.",
    },
  ],
  homepageUrl: "https://transcriptfetch.com",
  actions: transcriptfetchActions,
};
