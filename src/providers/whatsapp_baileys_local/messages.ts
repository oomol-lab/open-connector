import type { WAMessage } from "@whiskeysockets/baileys";

import { getContentType, normalizeMessageContent, proto } from "@whiskeysockets/baileys";

export interface WhatsappMedia {
  mimeType: string | null;
  fileName: string | null;
  status: "not_downloaded" | "downloaded" | "retry_pending" | "missing_payload" | "unavailable";
  sha256?: string;
  sizeBytes?: number;
  error?: string | null;
  messageRequestedAt?: number;
}

export interface WhatsappMessage {
  id: string;
  chatId: string;
  chatName?: string;
  sender: string | null;
  senderName: string | null;
  fromMe: boolean;
  timestamp: number | null;
  editedTimestamp?: number;
  type: string;
  protocolType?: string;
  reactionTargetMessageId?: string;
  text: string;
  deleted?: boolean;
  media?: WhatsappMedia;
  provenance?: "received" | "retained_import";
}

/** Keep WhatsApp timestamps in seconds, including protobuf Long values. */
export function messageTimestamp(message: WAMessage): number {
  const value = message.messageTimestamp;
  return Number(value ?? 0);
}

/** Project readable content without discarding the full protobuf stored beside it. */
export function normalizeMessage(message: WAMessage): WhatsappMessage {
  const content = normalizeMessageContent(message.message);
  const type = getContentType(content) ?? "unknown";
  const poll =
    content?.pollCreationMessage ??
    content?.pollCreationMessageV2 ??
    content?.pollCreationMessageV3 ??
    content?.pollCreationMessageV5;
  const pollText = poll
    ? [poll.name, ...(poll.options ?? []).flatMap((option) => (option.optionName ? [`- ${option.optionName}`] : []))]
        .filter(Boolean)
        .join("\n")
    : undefined;
  const media =
    content?.imageMessage ??
    content?.videoMessage ??
    content?.ptvMessage ??
    content?.audioMessage ??
    content?.documentMessage ??
    content?.stickerMessage;
  return {
    id: message.key.id ?? "",
    chatId: message.key.remoteJid ?? "",
    sender: message.key.participant ?? message.key.remoteJid ?? null,
    senderName: message.pushName ?? null,
    fromMe: message.key.fromMe === true,
    timestamp: messageTimestamp(message) || null,
    editedTimestamp: message.message?.editedMessage ? messageTimestamp(message) || undefined : undefined,
    type,
    reactionTargetMessageId: content?.reactionMessage?.key?.id || undefined,
    protocolType:
      content?.protocolMessage?.type == null
        ? undefined
        : proto.Message.ProtocolMessage.Type[content.protocolMessage.type],
    text:
      content?.conversation ??
      content?.extendedTextMessage?.text ??
      content?.imageMessage?.caption ??
      content?.videoMessage?.caption ??
      content?.documentMessage?.caption ??
      content?.buttonsResponseMessage?.selectedDisplayText ??
      content?.listResponseMessage?.title ??
      content?.templateButtonReplyMessage?.selectedDisplayText ??
      content?.reactionMessage?.text ??
      pollText ??
      "",
    media: media
      ? {
          mimeType: media.mimetype ?? null,
          fileName: content?.documentMessage?.fileName ?? null,
          status: "not_downloaded",
          sha256: media.fileSha256 ? Buffer.from(media.fileSha256).toString("hex") : undefined,
          sizeBytes: media.fileLength == null ? undefined : Number(media.fileLength),
        }
      : undefined,
    provenance: "received",
  };
}
