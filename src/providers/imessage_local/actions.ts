import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "imessage_local";
const source = {
  source: s.literal("configured_local_messages_database"),
};
const limit = s.integer("Maximum matching rows to return.", {
  minimum: 1,
  maximum: 500,
  default: 50,
});
const chat = s.requiredObject("A conversation with at least one locally stored message.", {
  id: s.positiveInteger("Local chat row ID."),
  name: s.string("Stored chat name, not a verified contact name."),
  identifier: s.string("Stored chat identifier."),
  service: s.string("Stored service, such as iMessage or SMS."),
  last_message_at: s.dateTime("Latest locally stored message date."),
});
const attachment = s.requiredObject(
  "Attachment metadata. Use attachmentId with download_attachment; local paths stay private.",
  {
    attachmentId: s.nonEmptyString("Attachment identifier within the selected message."),
    transfer_name: s.string("Stored transfer name."),
    uti: s.string("Uniform type identifier."),
    mime_type: s.string("Stored MIME type."),
    total_bytes: s.nonNegativeInteger("Stored byte size."),
    is_sticker: s.boolean("Whether this is a sticker."),
    missing: s.boolean("Whether the local attachment file is unavailable."),
  },
);
const message = s.requiredObject("A locally stored message or reaction event.", {
  id: s.positiveInteger("Local message row ID."),
  chat_id: s.nonNegativeInteger("Local chat row ID; zero means this retained message has no chat association."),
  guid: s.string("Stored GUID, possibly empty."),
  reply_to_guid: s.optional(s.string("Referenced message GUID when available.")),
  sender: s.string("Stored sender handle."),
  is_from_me: s.boolean("The Messages database's native outgoing-message flag."),
  text: s.string("Text decoded by imsg, possibly empty."),
  created_at: s.dateTime("Stored message date."),
  attachments: s.optional(s.array(attachment)),
  event: s.optional(
    s.object(
      "Recognized source announcement; message text is preserved separately.",
      {
        type: s.literal("location_sharing"),
        state: s.stringEnum(["started", "stopped"]),
        direction: s.stringEnum(["incoming", "outgoing"]),
      },
      { required: ["type", "state"] },
    ),
  ),
  reactions: s.array(
    s.requiredObject("iMessage data.", {
      id: s.positiveInteger("Local row identifier."),
      type: s.string(),
      emoji: s.string(),
      sender: s.string(),
      is_from_me: s.boolean(),
      created_at: s.dateTime("Stored timestamp."),
    }),
  ),
  chat_name: s.optional(s.string()),
  chat_identifier: s.optional(s.string()),
  chat_participants: s.optional(
    s.array(s.string(), { description: "Member handles recorded for this chat in Messages." }),
  ),
  edited_at: s.optional(s.dateTime("Stored timestamp.")),
  unsent_at: s.optional(s.dateTime("Stored timestamp.")),
  balloon_bundle_id: s.optional(s.string()),
  is_reaction: s.optional(s.boolean()),
  reaction_type: s.optional(s.string()),
  reaction_emoji: s.optional(s.string()),
  is_reaction_add: s.optional(s.boolean()),
  reacted_to_guid: s.optional(s.string()),
  url_preview: s.optional(
    s.requiredObject("iMessage data.", {
      id: s.positiveInteger("Local row identifier."),
      guid: s.string(),
      balloon_bundle_id: s.string(),
      created_at: s.dateTime("Stored timestamp."),
    }),
  ),
});

export const imessageLocalActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_status",
    operationType: "read",
    description:
      "Check imsg installation and read at most one chat's metadata to test database readability. Does not read message bodies.",
    inputSchema: s.object({}),
    outputSchema: s.requiredObject("Local reader installation and database readability.", {
      ...source,
      platform: s.string(),
      databaseConfigured: s.boolean(),
      installed: s.boolean(),
      version: s.nullableString("Installed version when successfully checked."),
      databaseId: s.nullableString("Local database generation; not account identity."),
      databaseReadable: s.boolean(),
      hasChats: s.nullableBoolean("Null if readability was not established."),
      ready: s.boolean("Whether this process successfully listed chats, including a valid empty result."),
      reason: s.nullableString("Stable failure category, or null on success."),
      guidance: s.nullableString("Sanitized remediation guidance."),
      hostProcessId: s.positiveInteger("OpenConnector process that launched the probe."),
    }),
    followUpActions: [`${service}.list_chats`],
  }),
  defineProviderAction(service, {
    name: "list_chats",
    operationType: "read",
    description:
      "List recent local chats, newest first. No cursor is available; reaching the limit does not prove more rows exist. Locally stored data may be incomplete.",
    inputSchema: s.object({ limit }),
    outputSchema: s.requiredObject(
      "A bounded recent chat listing. Use list_messages without chatId to enumerate all locally stored messages.",
      {
        ...source,
        chats: s.array(chat),
        limit: s.positiveInteger("Requested limit."),
        limitReached: s.boolean("The result filled the limit; this is not a has-more flag."),
        completeness: s.literal("unknown"),
      },
    ),
    followUpActions: [`${service}.read_messages`],
  }),
  defineProviderAction(service, {
    name: "read_messages",
    operationType: "read",
    description:
      "Read matching messages newest first. imsg 0.19.0 applies date and participant filters before the limit. Use list_messages for resumable historical reads and get_message for an exact GUID.",
    inputSchema: s.object(
      {
        chatId: s.positiveInteger("Chat ID from list_chats.", { maximum: Number.MAX_SAFE_INTEGER }),
        limit,
        start: s.string("Inclusive UTC start, YYYY-MM-DDTHH:mm:ss[.SSS]Z.", { format: "date-time" }),
        end: s.string("Exclusive UTC end, YYYY-MM-DDTHH:mm:ss[.SSS]Z.", { format: "date-time" }),
        participants: s.array(
          s.string("Exact sender handle, matched case-insensitively; no commas, whitespace, or leading hyphen.", {
            minLength: 1,
            maxLength: 320,
          }),
          { minItems: 1, maxItems: 20 },
        ),
        attachments: s.boolean({
          description:
            "Include attachment identifiers and local availability. Use download_attachment for original bytes or a PNG preview.",
          default: false,
        }),
      },
      { required: ["chatId"] },
    ),
    outputSchema: s.requiredObject("A bounded page of matching recent messages.", {
      ...source,
      messages: s.array(message),
      limit: s.positiveInteger("Requested limit."),
      filterScope: s.literal("filters_before_limit"),
      completeness: s.literal("unknown"),
    }),
  }),
  defineProviderAction(service, {
    name: "list_messages",
    operationType: "read",
    description:
      "Read locally stored history in stable row order, including reaction additions and removals. Omit chatId for all local chats. Always persist nextCursor, including empty pages; hasMore controls catch-up, and the final cursor can be polled for new rows. Edits to existing rows require a history refresh. Cursors must be reset if the database is replaced.",
    inputSchema: s.object({
      chatId: s.positiveInteger("Local row identifier."),
      limit,
      cursor: s.string("Opaque cursor returned by this action.", { maxLength: 2048 }),
    }),
    outputSchema: s.requiredObject("iMessage data.", {
      ...source,
      databaseId: s.string(),
      messages: s.array(message),
      nextCursor: s.string(),
      hasMore: s.boolean(),
      completeness: s.literal("locally_stored_only"),
    }),
  }),
  defineProviderAction(service, {
    name: "get_message",
    operationType: "read",
    description:
      "Read one exact message GUID in its original chat, including attachments and current reactions. A source row suppressed by imsg returns message=null with its raw event tags, never a guessed meaning or another message.",
    inputSchema: s.requiredObject("iMessage data.", {
      chatId: s.nonNegativeInteger("Chat ID from the message; zero selects only messages without a chat association."),
      messageId: s.nonEmptyString("Original message GUID.", { maxLength: 256 }),
    }),
    outputSchema: s.requiredObject("iMessage data.", {
      ...source,
      chatId: s.nonNegativeInteger("Chat ID from the message; zero selects only messages without a chat association."),
      messageId: s.string(),
      message: s.nullable(message),
      sourceFields: s.object(
        "Raw event tags and mutation timestamps; no inferred interpretation.",
        {},
        { additionalProperties: true },
      ),
      reason: s.nullableString("Reason when the source message is suppressed."),
    }),
  }),
  defineProviderAction(service, {
    name: "download_attachment",
    operationType: "read",
    description:
      "Read the original local attachment belonging to an exact chat/message and return a transit download. Does not fetch missing iCloud media. Optional PNG previews support HEIC/HEIF/JPEG/PNG and preserve the original. Unsent messages and paths outside the configured Messages attachment directory are rejected.",
    inputSchema: s.object(
      {
        chatId: s.nonNegativeInteger(
          "Chat ID from the message; zero selects only messages without a chat association.",
        ),
        messageId: s.nonEmptyString("Original message GUID.", { maxLength: 256 }),
        attachmentId: s.nonEmptyString("Identifier from this message's attachment metadata."),
        representation: s.stringEnum(["original", "png"], { default: "original" }),
      },
      { required: ["chatId", "messageId", "attachmentId"] },
    ),
    outputSchema: s.requiredObject("iMessage data.", {
      file: s.requiredObject("iMessage data.", {
        fileId: s.string(),
        downloadUrl: s.url("Temporary attachment download URL."),
        sizeBytes: s.nonNegativeInteger("Byte size."),
        name: s.string(),
        mimeType: s.string(),
      }),
      representation: s.stringEnum(["original", "png"]),
      originalSha256: s.string(),
      sha256: s.string(),
    }),
  }),
];
