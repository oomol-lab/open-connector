import type { ProviderDefinition } from "../../core/types.ts";

import { screenshotrunActions } from "./actions.ts";

/** ScreenshotRun: a hosted screenshot API that renders pages in a real browser. */
export const provider: ProviderDefinition = {
  service: "screenshotrun",
  displayName: "ScreenshotRun",
  description: "Capture web pages as images or PDF files and read them as Markdown with the ScreenshotRun API.",
  categories: ["Developer Tools", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk_live_...",
      description:
        "Sign in at https://screenshotrun.com and create a key on the API Keys page of the dashboard. The key is shown only once. Leave Allowed Domains empty: a key restricted to browser domains is refused here.",
    },
  ],
  homepageUrl: "https://screenshotrun.com",
  actions: screenshotrunActions,
};
