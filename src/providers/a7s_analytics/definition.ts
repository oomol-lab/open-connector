import type { ProviderDefinition } from "../../core/types.ts";

import { a7sAnalyticsActions } from "./actions.ts";

/** Read-only HTTP API provider for A7s Analytics (A7s.ai). */
export const provider: ProviderDefinition = {
  service: "a7s_analytics",
  displayName: "A7s Analytics",
  description:
    "Query human and AI traffic, session quality, revenue attribution, Google Search Console, and Cloudflare edge analytics from A7s Analytics (A7s.ai) through its read-only HTTP API.",
  categories: ["Data", "Marketing"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "a7s_...",
      description:
        "Create a workspace read-only API key under Settings > API Keys in A7s Analytics (A7s.ai). Requests authenticate with Authorization: Bearer a7s_...; see https://a7s.ai/docs/api.",
      extraFields: [],
    },
  ],
  homepageUrl: "https://a7s.ai",
  actions: a7sAnalyticsActions,
};
