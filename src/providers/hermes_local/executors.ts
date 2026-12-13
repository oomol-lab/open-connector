import type { ProviderExecutors } from "../../core/types.ts";

import { homedir } from "node:os";
import { join } from "node:path";
import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { hermesHandlers } from "./runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors({
  service: "hermes_local",
  handlers: hermesHandlers,
  createContext(context) {
    if (process.env.OOMOL_CONNECT_ENABLE_HERMES_LOCAL !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_HERMES_LOCAL=1 on the host to enable it.",
      );
    }
    return {
      root: join(homedir(), ".hermes"),
      transitFiles: context.transitFiles,
    };
  },
  fallbackMessage: "Hermes history could not be read",
});
