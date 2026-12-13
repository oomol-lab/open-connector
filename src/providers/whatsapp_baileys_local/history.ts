import type { HistoryRequest } from "./store.ts";
import type { WASocket } from "@whiskeysockets/baileys";

import { jidNormalizedUser, proto } from "@whiskeysockets/baileys";

/** Request only this account's own phone history; no user-visible chat message is sent. */
export async function requestOlderHistory(socket: WASocket, request: HistoryRequest): Promise<void> {
  if (!socket.user?.id) throw new Error("WhatsApp is not authenticated.");
  // Baileys 7.0.0-rc14 omits this history request attribute. Remove this narrow
  // correction when upstream PR 2853 ships in a verified release.
  await socket.relayMessage(
    jidNormalizedUser(socket.user.id),
    {
      protocolMessage: {
        type: proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_MESSAGE,
        peerDataOperationRequestMessage: {
          peerDataOperationRequestType: proto.Message.PeerDataOperationRequestType.HISTORY_SYNC_ON_DEMAND,
          historySyncOnDemandRequest: {
            chatJid: request.chatId,
            oldestMsgId: request.messageId,
            oldestMsgFromMe: request.fromMe,
            // The upstream correction uses epoch seconds despite the field name.
            oldestMsgTimestampMs: request.timestamp,
            onDemandMsgCount: 100,
          },
        },
      },
    },
    {
      messageId: request.requestId,
      additionalAttributes: { category: "peer", push_priority: "high_force", privacy_sensitive: "1" },
      additionalNodes: [{ tag: "meta", attrs: { appdata: "default" } }],
    },
  );
}
