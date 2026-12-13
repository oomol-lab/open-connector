import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "whatsapp_baileys_local";
const limit = s.integer({
  minimum: 1,
  maximum: 200,
  default: 100,
  description: "Page size; this does not limit total retained history.",
});

const chat = s.object(
  "One WhatsApp chat.",
  {
    id: s.nonEmptyString("WhatsApp chat JID."),
    name: s.string("Chat display name when available."),
    unreadCount: s.integer("Unread message count when available."),
    conversationTimestamp: s.nullableInteger("Unix timestamp of the latest known conversation activity."),
    messageCount: s.integer("Number of retained messages in this chat."),
    earliestTimestamp: s.nullableInteger("Earliest retained message, in epoch seconds; not proof of complete history."),
    latestTimestamp: s.nullableInteger("Latest retained message, in epoch seconds."),
    mediaNotDownloaded: s.integer("Retained messages whose known media has not been downloaded."),
    retainedImportCount: s.integer("Previously captured projections lacking the full original protobuf."),
    historyState: s.string(
      "not_requested, no_anchor, pending, received, no_progress, no_response, or failed. None asserts complete phone history.",
    ),
    historyRequestedAt: s.nullableInteger("Latest older-history request time, in epoch milliseconds."),
    historyError: s.nullableString("Explanation of a stopped history request."),
  },
  { optional: ["name", "unreadCount", "conversationTimestamp"] },
);

const message = s.object(
  "One normalized WhatsApp message.",
  {
    id: s.nonEmptyString("WhatsApp message ID."),
    chatId: s.nonEmptyString("Remote chat JID."),
    chatName: s.string("Stored chat name, included in the change feed."),
    sender: s.nullableString("Sender JID when available."),
    senderName: s.nullableString("Sender display name when available."),
    fromMe: s.boolean("Whether the local account sent the message."),
    timestamp: s.nullableInteger("Original message sent time, in epoch seconds; unchanged by edits."),
    editedTimestamp: s.integer(
      "Latest applied source edit time, in epoch seconds, when known. Not a sync or ingestion time.",
    ),
    type: s.string("Baileys message content type."),
    protocolType: s.string(
      "Native protocol subtype, such as MESSAGE_EDIT or HISTORY_SYNC_NOTIFICATION, when available.",
    ),
    reactionTargetMessageId: s.nonEmptyString("ID of the message this reaction applies to, when available."),
    text: s.string(
      "Extracted text, caption, or reaction emoji. An empty emoji on a source reaction indicates removal.",
    ),
    deleted: s.boolean("Whether a source deletion was received. Previously retained text is preserved."),
    provenance: s.string(
      "received for a full source payload, or retained_import for a previously captured projection.",
    ),
    media: s.object(
      "Media recovery metadata; use download_attachment to retrieve bytes.",
      {
        mimeType: s.nullableString("Source MIME type, when available."),
        fileName: s.nullableString("Source file name, when available."),
        status: s.string("not_downloaded, downloaded, retry_pending, missing_payload, or unavailable."),
        sha256: s.string("SHA-256 of the original decrypted file, when known."),
        sizeBytes: s.integer("Original file length in bytes, when known."),
        error: s.nullableString("Last media recovery issue."),
        messageRequestedAt: s.integer("Time original message details were requested, in epoch milliseconds."),
      },
      { optional: ["sha256", "sizeBytes", "error", "messageRequestedAt"] },
    ),
  },
  {
    optional: [
      "sender",
      "senderName",
      "timestamp",
      "editedTimestamp",
      "deleted",
      "provenance",
      "media",
      "chatName",
      "protocolType",
      "reactionTargetMessageId",
    ],
  },
);

export const whatsappBaileysLocalActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_status",
    operationType: "read",
    description: "Start or inspect the local Baileys session. Use the local terminal helper for pairing.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Local Baileys session status.",
      {
        status: s.string(
          "Session status such as starting, qr_pending, authenticated, disconnected, logged_out, or error.",
        ),
        registered: s.boolean("Whether a persisted WhatsApp login is present."),
        userId: s.nullableString("The connected WhatsApp account JID when authenticated."),
        userName: s.nullableString("The connected WhatsApp account display name when available."),
        qrCode: s.nullableString("Always null. Pair using the local terminal helper."),
        chatCount: s.integer("Number of persistently stored chats."),
        messageCount: s.integer("Number of persistently stored messages."),
        durableHistory: s.boolean("Whether an account-scoped persistent message store is open."),
        historyRunning: s.boolean("Whether older-history retrieval is running."),
        historyStates: s.unknownObject("Counts of chats by last history-request state."),
        completeness: s.string("unknown: retained history is not a complete-phone-history guarantee."),
        lastError: s.nullableString("Last connection error when one is available."),
      },
      { required: ["status", "registered", "chatCount", "messageCount"] },
    ),
  }),
  defineProviderAction(service, {
    name: "list_message_names",
    operationType: "read",
    description: "Read group titles and the known names or phone numbers of retained message senders for this account.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.requiredObject("WhatsApp conversation and sender identities.", {
      senders: s.array(
        "Senders of retained incoming messages.",
        s.object(
          "Source identity.",
          {
            id: s.string("Sender ID on the message."),
            name: s.string("Known sender name."),
            phone: s.string("Phone number supplied by WhatsApp."),
          },
          { required: ["id"] },
        ),
      ),
      groups: s.array(
        "Groups visible to this account.",
        s.requiredObject("Group identity and title.", {
          id: s.string("WhatsApp group ID."),
          name: s.string("Current group title."),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_chats",
    operationType: "read",
    description: "Page through all stored chats by chat ID, including per-chat history coverage.",
    inputSchema: s.object("Optional chat-list pagination.", {
      limit,
      cursor: s.string("nextCursor from the preceding chat page."),
    }),
    outputSchema: s.object("Local WhatsApp chats.", {
      chats: s.array("Persistently stored chats.", chat),
      nextCursor: s.nullableString("Pass as cursor to continue; null ends the stored chat listing."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_messages",
    operationType: "read",
    description:
      "Page through all retained messages for one chat, newest first. Stored history remains readable while disconnected.",
    inputSchema: s.object(
      "Chat message query.",
      {
        chatId: s.nonEmptyString("WhatsApp chat JID, such as 12025550100@s.whatsapp.net."),
        limit,
        cursor: s.string("nextCursor returned by the preceding page for this account and chat."),
      },
      { required: ["chatId"] },
    ),
    outputSchema: s.object("Local WhatsApp messages.", {
      chatId: s.nonEmptyString("Requested WhatsApp chat JID."),
      messages: s.array("Messages in reverse chronological order.", message),
      nextCursor: s.nullableString(
        "Pass as cursor to continue; null ends retained history, not necessarily phone history.",
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "get_message",
    operationType: "read",
    description: "Read an exact retained chat/message reference without scanning recent messages.",
    inputSchema: s.object(
      "Exact message reference.",
      {
        chatId: s.nonEmptyString("Source chat JID."),
        messageId: s.nonEmptyString("Source message ID."),
        fromMe: s.boolean("Optional direction to resolve an ambiguous message ID."),
      },
      { required: ["chatId", "messageId"] },
    ),
    outputSchema: s.object("Retained message, or null when not retained.", { message: s.nullable(message) }),
  }),
  defineProviderAction(service, {
    name: "list_changes",
    operationType: "read",
    description:
      "Read all retained messages and subsequent changes using a durable increasing cursor. Includes newly recovered older messages.",
    inputSchema: s.object("Resume after the preceding nextAfter; begin at zero.", {
      after: s.integer({
        minimum: 0,
        maximum: Number.MAX_SAFE_INTEGER,
        default: 0,
        description: "Last consumed change sequence for this account/store.",
      }),
      limit,
    }),
    outputSchema: s.object("Changes to retained messages.", {
      messages: s.array("Current message versions, including source deletion markers.", message),
      nextAfter: s.integer("Persist this sequence after successfully processing the page."),
      hasMore: s.boolean("Whether another page is immediately available."),
    }),
  }),
  defineProviderAction(service, {
    name: "download_attachment",
    operationType: "read",
    description:
      "Download and preserve original media from the verified cache or WhatsApp servers. Never requests recovery from the phone. Missing original details and expired server locations remain explicit; temporary transport failures remain retryable.",
    inputSchema: s.object(
      "Exact retained message reference.",
      {
        chatId: s.nonEmptyString("Source chat JID."),
        messageId: s.nonEmptyString("Source message ID."),
        fromMe: s.boolean("Direction, when needed to disambiguate the message."),
      },
      { required: ["chatId", "messageId"] },
    ),
    outputSchema: s.object(
      "Media recovery result.",
      {
        status: s.string("downloaded, retry_pending, missing_payload, or unavailable."),
        message: s.nullable(message),
        file: s.object("Temporary file containing verified original bytes.", {
          fileId: s.string("Temporary file ID."),
          downloadUrl: s.string("Temporary local download URL."),
          name: s.string("File name."),
          mimeType: s.string("Media MIME type."),
          sizeBytes: s.integer("File length in bytes."),
        }),
      },
      { optional: ["file"] },
    ),
  }),
  defineProviderAction(service, {
    name: "request_history",
    operationType: "read",
    description:
      "Explicitly request one older-history batch for a retained chat from the phone. No automatic continuation or background requests. Does not send a chat message or mark messages read.",
    inputSchema: s.object(
      "Chat whose history request should be retried.",
      { chatId: s.nonEmptyString("Source chat JID with at least one retained message.") },
      { required: ["chatId"] },
    ),
    outputSchema: s.object("History retry queued; observe list_chats for results.", {
      queued: s.boolean("Retry has been queued."),
      chatId: s.nonEmptyString("Requested source chat JID."),
    }),
  }),
];
