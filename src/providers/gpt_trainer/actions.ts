import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const chatbotUuid = s.string("Chatbot UUID.", { minLength: 1 });
const sessionUuid = s.string("Session UUID.", { minLength: 1 });
const identity = {
  uuid: s.string("Resource UUID."),
  created_at: s.string("Creation timestamp."),
  modified_at: s.string("Last modification timestamp."),
};
const chatbot = s.looseObject("Chatbot details with upstream fields preserved.", {
  ...identity,
  name: s.string("Chatbot name."),
  meta: s.looseObject("Chatbot configuration."),
});
const session = s.looseObject("Session details with upstream fields preserved.", {
  ...identity,
  meta: s.looseObject("Session metadata, including submitted lead and identity data."),
  initial_variables: s.looseObject("Initial session variables."),
});
const message = s.looseObject("Message details with upstream fields preserved.", {
  ...identity,
  query: s.string("User query."),
  response: s.string("Assistant response."),
  finish_reason: s.string("Generation finish reason."),
  cite_data_json: s.string("Citation data encoded as JSON."),
  meta_json: s.string("Message metadata encoded as JSON."),
});
const textOutput = s.requiredObject("Text result.", { text: s.string("Complete response text.") });
export const actions: ActionDefinition[] = [
  defineProviderAction("gpt_trainer", {
    name: "list_chatbots",
    operationType: "read",
    description: "List the chatbots belonging to the authenticated user.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Chatbot list input.", {}),
    outputSchema: s.requiredObject("Chatbot list result.", {
      chatbots: s.array("Available chatbots.", chatbot),
    }),
  }),
  defineProviderAction("gpt_trainer", {
    name: "get_chatbot",
    operationType: "read",
    description: "Fetch one chatbot by UUID.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Chatbot lookup input.", { chatbot_uuid: chatbotUuid }),
    outputSchema: chatbot,
  }),
  defineProviderAction("gpt_trainer", {
    name: "create_session",
    operationType: "write",
    description: "Create a conversation session for an existing chatbot, optionally supplying initial variables.",
    requiredScopes: [],
    inputSchema: s.object(
      "Session creation input.",
      {
        chatbot_uuid: chatbotUuid,
        initial_variables: s.record("Flat initial variables to store in the session.", {
          type: ["string", "number", "boolean", "null"],
          description: "An initial scalar value.",
        }),
      },
      { optional: ["initial_variables"] },
    ),
    outputSchema: session,
  }),
  defineProviderAction("gpt_trainer", {
    name: "list_sessions",
    operationType: "read",
    description: "List a chatbot's sessions, optionally filtered by inclusive creation timestamps.",
    requiredScopes: [],
    inputSchema: s.object(
      "Session list input.",
      {
        chatbot_uuid: chatbotUuid,
        start_timestamp: s.string("Inclusive creation start time; normalized to UTC with milliseconds.", {
          format: "date-time",
        }),
        end_timestamp: s.string("Inclusive creation end time; normalized to UTC with milliseconds.", {
          format: "date-time",
        }),
      },
      { optional: ["start_timestamp", "end_timestamp"] },
    ),
    outputSchema: s.requiredObject("Session list result.", {
      sessions: s.array("Matching sessions.", session),
    }),
  }),
  defineProviderAction("gpt_trainer", {
    name: "get_session",
    operationType: "read",
    description: "Fetch one conversation session by UUID.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Session lookup input.", { session_uuid: sessionUuid }),
    outputSchema: session,
  }),
  defineProviderAction("gpt_trainer", {
    name: "delete_session",
    operationType: "destructive",
    description: "Delete a conversation session by UUID.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Session deletion input.", { session_uuid: sessionUuid }),
    outputSchema: s.looseObject("Session deletion result.", {
      success: s.boolean("Whether deletion succeeded."),
    }),
  }),
  defineProviderAction("gpt_trainer", {
    name: "send_message",
    operationType: "write",
    description:
      "Send a query to a session and collect the streamed reply as text. Use list_messages afterward for stored message details and citations.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Message creation input.", {
      session_uuid: sessionUuid,
      query: s.string("User query to send.", { minLength: 1 }),
    }),
    outputSchema: textOutput,
  }),
  defineProviderAction("gpt_trainer", {
    name: "list_messages",
    operationType: "read",
    description: "List stored messages and citations in a conversation session.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Message list input.", { session_uuid: sessionUuid }),
    outputSchema: s.requiredObject("Message list result.", {
      messages: s.array("Stored conversation messages.", message),
    }),
  }),
  defineProviderAction("gpt_trainer", {
    name: "get_session_history",
    operationType: "read",
    description: "Fetch a session's conversation history as a plain-text transcript.",
    requiredScopes: [],
    inputSchema: s.requiredObject("Session history input.", { session_uuid: sessionUuid }),
    outputSchema: textOutput,
  }),
];
