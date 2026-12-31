import type { ProviderDefinition } from "../../core/types.ts";

import { snapshotarchiveActions } from "./actions.ts";

/** SnapshotArchive: scheduled screenshots of web pages, kept by date, with visual change detection. */
export const provider: ProviderDefinition = {
  service: "snapshotarchive",
  displayName: "SnapshotArchive",
  description:
    "Capture web pages on a schedule with SnapshotArchive, find what a page looked like on a past date, and see what changed between captures.",
  categories: ["Developer Tools", "Design & Media"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "SNAPSHOTARCHIVE_API_KEY",
      description:
        "Create a key at https://snapshotarchive.com/dashboard/api-keys. API keys need the Pro plan or higher. If the key has a list of allowed IP addresses, the address of this server has to be on it.",
    },
  ],
  homepageUrl: "https://snapshotarchive.com",
  actions: snapshotarchiveActions,
};
