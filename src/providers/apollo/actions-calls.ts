import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { idList, listOutput, pageFields, rawOutput } from "./schemas.ts";
const callFields: Record<string, JsonSchema> = {
  logged: s.boolean("Whether the call is logged."),
  userIds: idList("Associated user IDs."),
  contactId: s.string("Associated contact ID."),
  accountId: s.string("Associated account ID."),
  toNumber: s.string("Called number."),
  fromNumber: s.string("Calling number."),
  status: s.string("Apollo call status."),
  startTime: s.string("Call start time."),
  endTime: s.string("Call end time."),
  duration: s.integer("Call duration in seconds."),
  phoneCallPurposeId: s.string("Apollo call purpose ID."),
  phoneCallOutcomeId: s.string("Apollo call outcome ID."),
  note: s.string("Call notes."),
};
export const apolloCallActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_call_record",
    description: "Log an external call in Apollo. Does not place a phone call. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object("Call record.", callFields, { required: [] }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "update_call_record",
    description: "Update a logged Apollo call. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Call record changes.",
      { callId: s.nonEmptyString("Call record ID."), ...callFields },
      { required: ["callId"] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "search_calls",
    description: "Search Apollo call records and return one page with pagination metadata. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Call filters.",
      {
        dateMin: s.string("Earliest call date."),
        dateMax: s.string("Latest call date."),
        durationMin: s.integer("Minimum call duration in seconds."),
        durationMax: s.integer("Maximum call duration in seconds."),
        inbound: s.stringEnum("Call direction: incoming or outgoing.", ["incoming", "outgoing"]),
        userIds: idList("User IDs."),
        contactLabelIds: idList("Contact list IDs."),
        phoneCallPurposeIds: idList("Call purpose IDs."),
        phoneCallOutcomeIds: idList("Call outcome IDs."),
        keywords: s.string("Call search keywords."),
        ...pageFields,
      },
      { required: [] },
    ),
    outputSchema: listOutput("calls"),
  }),
];
