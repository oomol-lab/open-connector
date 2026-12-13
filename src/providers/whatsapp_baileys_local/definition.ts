import type { ProviderDefinition } from "../../core/types.ts";

import { whatsappBaileysLocalActions } from "./actions.ts";

const service = "whatsapp_baileys_local";

/** Local executors require Node.js and persist the Baileys session on this host. */
export const nodeOnly = true;

/**
 * Local, read-only personal WhatsApp provider with durable Baileys history.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "WhatsApp (Local Baileys)",
  description:
    "Read a personal WhatsApp account through its existing local Baileys session. Retains received history on disk, pages through messages and chats, and requests older history from the phone. No chat-send, read-receipt, or logout actions are exposed.",
  categories: ["Communication"],
  authTypes: ["no_auth"],
  auth: [{ type: "no_auth" }],
  homepageUrl: "https://github.com/WhiskeySockets/Baileys",
  actions: whatsappBaileysLocalActions,
};
