import type { ProviderExecutors } from "../../core/types.ts";

import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { createICloudDriveActionContext, icloudDriveLocalActionHandlers } from "./runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors({
  service: "icloud_drive_local",
  handlers: icloudDriveLocalActionHandlers,
  createContext(context) {
    if (process.env.OOMOL_CONNECT_ENABLE_ICLOUD_DRIVE_LOCAL !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_ICLOUD_DRIVE_LOCAL=1 on the host to enable it.",
      );
    }
    return createICloudDriveActionContext(context.transitFiles, context.signal);
  },
  fallbackMessage: "Local iCloud Drive read failed",
});
