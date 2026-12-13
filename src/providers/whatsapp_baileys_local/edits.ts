import type { WAMessage, WAMessageKey, WAMessageUpdate } from "@whiskeysockets/baileys";

import { jidNormalizedUser, normalizeMessageContent, proto } from "@whiskeysockets/baileys";
import { createDecipheriv, hkdfSync } from "node:crypto";
import { messageTimestamp } from "./messages.ts";

/** Decode a retained edit into the same update shape Baileys emits for ordinary edits. */
export function decryptMessageEdit(
  message: WAMessage,
  getMessage: (key: WAMessageKey) => WAMessage | undefined,
  ownJids: readonly string[],
): WAMessageUpdate | undefined {
  const edit = normalizeMessageContent(message.message)?.secretEncryptedMessage;
  if (
    edit?.secretEncType !== proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT ||
    !edit.targetMessageKey?.id ||
    edit.encIv?.length !== 12 ||
    !edit.encPayload ||
    edit.encPayload.length < 16
  )
    return undefined;

  // The target key is from the editor's perspective. The envelope key is from ours,
  // exactly as in Baileys' ordinary MESSAGE_EDIT update path.
  const original = getMessage({ ...message.key, id: edit.targetMessageKey.id });
  if (!original) return undefined;
  const context = original.message?.messageContextInfo ?? normalizeMessageContent(original.message)?.messageContextInfo;
  const secret = context?.messageSecret;
  if (secret?.length !== 32) return undefined;
  const authors = senderJids(original, ownJids);
  const editors = senderJids(message, ownJids);
  // Group members also know the message secret; it does not authorize editing
  // another member's message. Only known aliases of the original author qualify.
  if (!authors.some((author) => editors.includes(author))) return undefined;
  const aliases = [...new Set([...authors, ...editors])];

  for (const author of aliases) {
    for (const editor of aliases) {
      let decoded: proto.Message;
      try {
        const info = Buffer.from(`${original.key.id}${author}${editor}Message Edit`);
        const key = hkdfSync("sha256", secret, Buffer.alloc(32), info, 32);
        const ciphertext = Buffer.from(edit.encPayload);
        const decipher = createDecipheriv("aes-256-gcm", key, edit.encIv);
        decipher.setAuthTag(ciphertext.subarray(-16));
        decoded = proto.Message.decode(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]));
      } catch {
        // PN and LID addresses can refer to the same author. Authentication must
        // succeed for a known address combination before any content is applied.
        continue;
      }
      const protocol = decoded.protocolMessage;
      if (
        protocol?.type !== proto.Message.ProtocolMessage.Type.MESSAGE_EDIT ||
        protocol.key?.id !== original.key.id ||
        !protocol.editedMessage
      )
        return undefined;
      const timestamp = protocol.timestampMs
        ? Math.floor(Number(protocol.timestampMs) / 1000)
        : messageTimestamp(message);
      // Updated payloads carry the edit time; their readable projections retain
      // the original sent date. An older retained edit must not overwrite a newer one.
      if (!Number.isSafeInteger(timestamp) || timestamp < messageTimestamp(original)) return undefined;
      return {
        key: original.key,
        update: {
          message: {
            editedMessage: { message: protocol.editedMessage },
          },
          messageTimestamp: timestamp,
        },
      };
    }
  }
  return undefined;
}

function senderJids(message: WAMessage, ownJids: readonly string[]): string[] {
  const key = message.key;
  const jids = key.fromMe
    ? ownJids
    : key.remoteJid?.endsWith("@g.us")
      ? [key.participant, key.participantAlt]
      : [key.remoteJid, key.remoteJidAlt];
  return [...new Set(jids.flatMap((jid) => (jid ? [jidNormalizedUser(jid)] : [])))];
}
