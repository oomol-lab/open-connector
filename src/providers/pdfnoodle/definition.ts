import type { ProviderDefinition } from "../../core/types.ts";

import { pdfnoodleActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "pdfnoodle",
  displayName: "pdf noodle",
  categories: ["Productivity"],
  homepageUrl: "https://pdfnoodle.com",
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "pdfnoodle_api_...",
      description:
        "Open API Keys in the sidebar at https://app.pdfnoodle.com and paste your key here. Setup guide: https://docs.pdfnoodle.com/api-reference/getting-started/authentication",
    },
  ],
  actions: pdfnoodleActions,
};
