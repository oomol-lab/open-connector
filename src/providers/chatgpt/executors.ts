import type { ProviderExecutors } from "../../core/types.ts";

import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { desktopHandlers } from "./desktop-runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors({
  service: "chatgpt",
  handlers: desktopHandlers,
  createContext(context) {
    if (process.env.OOMOL_CONNECT_ENABLE_CHATGPT !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_CHATGPT=1 on the host to enable it.",
      );
    }
    return {
      transitFiles: context.transitFiles,
      signal: context.signal,
    };
  },
  fallbackMessage: "ChatGPT history request failed",
});
