import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const conversation = s.requiredObject("Conversation metadata from ChatGPT.", {
  id: s.string(),
  title: s.string(),
  createdAt: s.nullableString("Creation date, when returned."),
  updatedAt: s.nullableString("Last update, when returned."),
  archived: s.boolean(),
});
const attachment = s.requiredObject(
  "An attachment reference returned with the message; download availability is checked separately.",
  {
    index: s.nonNegativeInteger("Nonnegative integer."),
    id: s.nullableString("ChatGPT file ID when present."),
    name: s.string(),
    mimeType: s.string(),
    available: s.boolean(),
  },
);
const message = s.requiredObject("A retained user or assistant message from authenticated ChatGPT history.", {
  id: s.string(),
  conversationId: s.string(),
  role: s.string(),
  text: s.string(),
  createdAt: s.nullableString(
    "Source message creation date; older desktop-tool records may retain a turn date until refreshed.",
  ),
  updatedAt: s.nullableString("Update date, when returned."),
  parentId: s.nullableString("Parent node ID."),
  active: s.boolean(),
  attachments: s.array(attachment),
  timestampSource: s.string("message for authenticated API dates; turn for retained legacy captures."),
  possiblyTruncated: s.boolean(
    "Whether an older desktop-tool capture may be truncated. Direct API reads have no imposed text limit.",
  ),
  nonTextContent: s.boolean("The message also contains attachment references."),
});
export const chatgptActions: ActionDefinition[] = [
  defineProviderAction("chatgpt", {
    name: "get_profile",
    operationType: "read",
    description: "Validate the managed desktop sign-in and return the stable connection identity.",
    inputSchema: s.object({}),
    outputSchema: s.requiredObject("Stable local connection identity bound to the authenticated remote account.", {
      accountId: s.string(),
      displayName: s.string(),
    }),
  }),
  defineProviderAction("chatgpt", {
    name: "list_conversations",
    operationType: "read",
    description:
      "Discover conversations updated since activation and retain previously captured chats. Enumerate active and archived chats separately; historical backfill remains off.",
    inputSchema: s.object({
      cursor: s.string(),
      limit: s.integer("Page size.", { minimum: 1, maximum: 100, default: 100 }),
      archived: s.boolean({ default: false }),
    }),
    outputSchema: s.requiredObject("One page of saved conversations.", {
      conversations: s.array(conversation),
      nextCursor: s.nullableString("Continue until null."),
    }),
  }),
  defineProviderAction("chatgpt", {
    name: "get_conversation",
    operationType: "read",
    description: "Read metadata and refresh forward messages for one conversation.",
    inputSchema: s.requiredObject("Conversation ID.", { conversationId: s.string() }),
    outputSchema: conversation,
  }),
  defineProviderAction("chatgpt", {
    name: "list_messages",
    operationType: "read",
    description:
      "Fetch the conversation on the first page, or reuse a capture matching sourceUpdatedAt. Pass nextCursor to read subsequent pages from the same saved copy. Includes retained user and assistant messages with full text, source dates and branch identity. Older uncaptured messages are excluded unless updated since activation.",
    inputSchema: s.object(
      {
        conversationId: s.string(),
        sourceUpdatedAt: s.string(
          "Optional updatedAt from list_conversations. Reuse the saved messages if this version was already fetched.",
        ),
        cursor: s.string(),
        limit: s.integer("Page size.", { minimum: 1, maximum: 200, default: 100 }),
      },
      { required: ["conversationId"] },
    ),
    outputSchema: s.requiredObject("One page of retained messages.", {
      messages: s.array(message),
      nextCursor: s.nullableString("Continue until null."),
    }),
  }),
  defineProviderAction("chatgpt", {
    name: "export_messages",
    operationType: "read",
    description:
      "Export a list_messages page as a temporary JSON file to preserve large message bodies across workflow response limits. Contains messages and nextCursor.",
    inputSchema: s.object(
      {
        conversationId: s.string(),
        sourceUpdatedAt: s.string(
          "Optional updatedAt from list_conversations. Reuse the saved messages if this version was already fetched.",
        ),
        cursor: s.string(),
        limit: s.integer("Page size.", { minimum: 1, maximum: 200, default: 100 }),
      },
      { required: ["conversationId"] },
    ),
    outputSchema: s.requiredObject("Temporary JSON page.", {
      fileId: s.string(),
      downloadUrl: s.string(),
      sizeBytes: s.nonNegativeInteger("Byte length."),
      name: s.string(),
      mimeType: s.string(),
    }),
  }),
  defineProviderAction("chatgpt", {
    name: "download_attachment",
    operationType: "read",
    description:
      "Download an available attachment through authenticated ChatGPT history and the standard temporary file service.",
    inputSchema: s.requiredObject("An attachment returned by list_messages.", {
      conversationId: s.string(),
      messageId: s.string(),
      index: s.nonNegativeInteger("Nonnegative integer."),
    }),
    outputSchema: s.requiredObject("Temporary download.", {
      fileId: s.string(),
      downloadUrl: s.string(),
      sizeBytes: s.nonNegativeInteger("Nonnegative integer."),
      name: s.string(),
      mimeType: s.string(),
    }),
  }),
];
