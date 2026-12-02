import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { apolloRaw, idList, listOutput, recordOutput } from "./schemas.ts";
export const apolloConversationActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "search_conversations",
    description:
      "Search Apollo meetings and dialer conversations. Returns one page with pagination metadata. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Conversation filters.",
      {
        page: s.integer("Page number.", { minimum: 1 }),
        numFetchResult: s.integer("Maximum number of results to fetch.", { minimum: 1 }),
        conversationType: s.stringEnum("Conversation type.", ["video_conference", "phone_call"]),
        accountId: s.string("Account ID."),
        contactIds: idList("Contact IDs."),
        tagIds: idList("Tag IDs."),
        trackerIds: idList("Tracker IDs."),
        organizationIds: idList("Organization IDs."),
        dateRange: s.object(
          "UTC date range.",
          { start: s.dateTime("Start time."), end: s.dateTime("End time.") },
          { required: [] },
        ),
        scorecardTemplateId: s.string("Scorecard template ID."),
        scorecardMaxRating: s.number("Maximum scorecard rating."),
        sortByField: s.string("Apollo conversation sort field."),
        enforceContactBoundary: s.boolean("Restrict results to conversations visible to the specified contacts."),
      },
      { required: [] },
    ),
    outputSchema: listOutput("conversations"),
  }),
  defineProviderAction("apollo", {
    name: "get_conversation",
    description:
      "Get an Apollo conversation, transcript, participants and recording metadata. Credit usage: 1 credit if the conversation has AI insights, otherwise 0.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Conversation lookup.", {
      conversationId: s.nonEmptyString("Conversation ID."),
    }),
    outputSchema: recordOutput("conversation"),
  }),
  defineProviderAction("apollo", {
    name: "export_conversations",
    description:
      "Start a conversation export for a UTC time range and notify a workspace member by email. Retrieve the file URL with get_conversation_export. Credit usage: 1 credit per exported conversation with AI insights, otherwise 0; charges accumulate across conversations.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("Conversation export request.", {
      startTime: s.dateTime("Start time, earlier than endTime."),
      endTime: s.dateTime("End time, later than startTime."),
      email: s.email("Workspace member to notify when ready."),
    }),
    outputSchema: s.requiredObject("Submitted conversation export.", {
      exportId: s.string("Export ID used to retrieve the result."),
      exportUrl: s.optional(s.string("Apollo export URL when supplied.")),
      raw: apolloRaw,
    }),
    followUpActions: ["apollo.get_conversation_export"],
  }),
  defineProviderAction("apollo", {
    name: "get_conversation_export",
    description:
      "Get the signed download URL for an Apollo conversation export. A 404 means not found or access denied and is not treated as a pending export. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Export lookup.", {
      exportId: s.nonEmptyString("Export ID returned by export_conversations."),
    }),
    outputSchema: s.requiredObject("Conversation export download.", {
      downloadUrl: s.string("Signed URL to the exported file."),
      raw: apolloRaw,
    }),
  }),
];
