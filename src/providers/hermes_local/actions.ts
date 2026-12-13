import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const limit = s.integer("Page size; continue with nextCursor until null.", { minimum: 1, maximum: 200, default: 100 });
const conversation = s.requiredObject("A locally retained Hermes session.", {
  id: s.string(),
  title: s.string(),
  source: s.string(),
  parentId: s.nullableString("Parent session, if any."),
  createdAt: s.dateTime("Source timestamp in UTC."),
  updatedAt: s.dateTime("Source timestamp in UTC."),
  archived: s.boolean(),
});
const attachment = s.requiredObject(
  "A media reference from the message. Only files in Hermes media directories can be downloaded.",
  {
    index: s.nonNegativeInteger("Nonnegative integer."),
    name: s.string(),
    mimeType: s.string(),
    available: s.boolean(),
  },
);
const message = s.requiredObject("A retained message, including inactive and compacted history when present.", {
  id: s.string(),
  conversationId: s.string(),
  role: s.string(),
  text: s.string(),
  createdAt: s.dateTime("Source timestamp in UTC."),
  active: s.boolean(),
  compacted: s.boolean(),
  toolName: s.nullableString("Tool name, if recorded."),
  toolCalls: s.nullableString("Original tool-call JSON, if retained."),
  finishReason: s.nullableString("Native completion reason, such as stop or tool_calls."),
  displayKind: s.nullableString("Native display classification, such as hidden or async_delegation_complete."),
  phase: s.nullableString("Native assistant phase, such as commentary or final_answer, when recorded."),
  sessionHidden: s.boolean("Whether the native conversation is hidden."),
  attachments: s.array(attachment),
});

export const hermesActions: ActionDefinition[] = [
  defineProviderAction("hermes_local", {
    name: "get_profile",
    operationType: "read",
    description: "Identify the local Hermes history store and check read access.",
    inputSchema: s.object({}),
    outputSchema: s.requiredObject("Local installation identity; not an authenticated cloud account.", {
      accountId: s.string(),
      displayName: s.string(),
      conversations: s.nonNegativeInteger("Nonnegative integer."),
    }),
  }),
  defineProviderAction("hermes_local", {
    name: "list_conversations",
    operationType: "read",
    description:
      "Enumerate all retained sessions, including archived sessions, in stable ID order. Repeat scans to discover edits and new sessions.",
    inputSchema: s.object({ limit, cursor: s.string() }),
    outputSchema: s.requiredObject("One page of sessions.", {
      conversations: s.array(conversation),
      nextCursor: s.nullableString("Continue until null."),
    }),
  }),
  defineProviderAction("hermes_local", {
    name: "get_conversation",
    operationType: "read",
    description: "Read metadata for one retained session.",
    inputSchema: s.requiredObject("Session identity.", { conversationId: s.string() }),
    outputSchema: conversation,
  }),
  defineProviderAction("hermes_local", {
    name: "list_messages",
    operationType: "read",
    description: "Read a session's retained messages by increasing message ID. No history-age cutoff is applied.",
    inputSchema: s.object({ conversationId: s.string(), cursor: s.string(), limit }, { required: ["conversationId"] }),
    outputSchema: s.requiredObject("One page of message history.", {
      messages: s.array(message),
      nextCursor: s.nullableString("Continue until null."),
    }),
  }),
  defineProviderAction("hermes_local", {
    name: "export_messages",
    operationType: "read",
    description:
      "Export one list_messages page as a temporary JSON file, preserving large tool outputs without exceeding workflow JSON response limits. The file contains messages and nextCursor.",
    inputSchema: s.object({ conversationId: s.string(), cursor: s.string(), limit }, { required: ["conversationId"] }),
    outputSchema: s.requiredObject("Temporary JSON page.", {
      fileId: s.string(),
      downloadUrl: s.string(),
      sizeBytes: s.nonNegativeInteger("Byte length."),
      name: s.string(),
      mimeType: s.string(),
    }),
  }),
  defineProviderAction("hermes_local", {
    name: "download_attachment",
    operationType: "read",
    description:
      "Copy one existing local message attachment to the standard temporary file service. Does not open arbitrary paths or fetch remote URLs.",
    inputSchema: s.requiredObject("A reference from list_messages.", {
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
