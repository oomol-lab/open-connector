import type { ProviderExecutors } from "../../core/types.ts";

import { defineProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { whatsappBaileysLocalActionHandlers } from "./runtime.ts";

export const executors: ProviderExecutors = defineProviderExecutors({
  service: "whatsapp_baileys_local",
  handlers: whatsappBaileysLocalActionHandlers,
  createContext(context) {
    if (process.env.OOMOL_CONNECT_ENABLE_WHATSAPP_BAILEYS_LOCAL !== "1") {
      throw new ProviderRequestError(
        403,
        "This provider is disabled. Set OOMOL_CONNECT_ENABLE_WHATSAPP_BAILEYS_LOCAL=1 on the host to enable it.",
      );
    }
    return {
      signal: context.signal,
      transitFiles: context.transitFiles,
    };
  },
  fallbackMessage: "Local WhatsApp read failed",
});
