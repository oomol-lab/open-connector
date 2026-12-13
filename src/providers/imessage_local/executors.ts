import type { ProviderExecutors } from "../../core/types.ts";

import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { createImsgContext } from "./process.ts";
import { imessageLocalHandlers } from "./runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors({
  service: "imessage_local",
  handlers: imessageLocalHandlers,
  createContext(context) {
    if (process.env.OOMOL_CONNECT_ENABLE_IMESSAGE_LOCAL !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_IMESSAGE_LOCAL=1 on the host to enable it.",
      );
    }
    return createImsgContext(context.signal, context.transitFiles);
  },
});
