import type { ProviderDefinition } from "../../core/types.ts";

import { icloudDriveLocalActions } from "./actions.ts";

const service = "icloud_drive_local";

/** Local executors require the macOS iCloud Drive mount and Node.js filesystem APIs. */
export const nodeOnly = true;

/**
 * Read-only access to the iCloud Drive folder mounted for the current macOS user.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "iCloud Drive (Local Read-Only)",
  description:
    "Read files and folders from the current macOS user's locally mounted iCloud Drive. Downloads may ask macOS to hydrate an iCloud placeholder, but this provider never writes, moves, or deletes documents.",
  categories: ["Productivity", "Storage"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://www.apple.com/icloud/icloud-drive/",
  actions: icloudDriveLocalActions,
};
