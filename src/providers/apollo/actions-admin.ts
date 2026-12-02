import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import {
  apolloRaw,
  apolloRecord,
  emptyInput,
  idList,
  listOutput,
  pageFields,
  rawOutput,
  recordOutput,
} from "./schemas.ts";
export const apolloAdminActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "get_current_user_profile",
    description: "Get the authenticated Apollo user and optional credit balances. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Profile lookup.",
      { includeCreditUsage: s.boolean("Include credit balances.") },
      { required: [] },
    ),
    outputSchema: recordOutput("user"),
  }),
  defineProviderAction("apollo", {
    name: "list_users",
    description: "List Apollo workspace users, one page at a time. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("User pagination.", pageFields, { required: [] }),
    outputSchema: listOutput("users"),
  }),
  defineProviderAction("apollo", {
    name: "get_user",
    description:
      "Find an Apollo workspace user by ID by paging through the official user list. Credit usage: 0 credits; may issue multiple API calls.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("User lookup.", { userId: s.nonEmptyString("Workspace user ID.") }),
    outputSchema: recordOutput("user"),
  }),
  defineProviderAction("apollo", {
    name: "list_fields",
    description:
      "List Apollo system, custom or CRM-synced fields. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Field source filter.",
      { source: s.stringEnum("Field source.", ["system", "custom", "crm_synced"]) },
      { required: [] },
    ),
    outputSchema: listOutput("fields"),
  }),
  defineProviderAction("apollo", {
    name: "get_typed_custom_fields",
    description:
      "List workspace custom field definitions and their types. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: listOutput("customFields"),
  }),
  defineProviderAction("apollo", {
    name: "create_custom_field",
    description: "Create an Apollo custom field for contacts, accounts or deals. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Custom field definition.",
      {
        label: s.string("Field label."),
        modality: s.stringEnum("Record type.", ["contact", "account", "opportunity"]),
        type: s.stringEnum("Field value type.", ["string", "textarea", "number", "date", "datetime", "boolean"]),
        meta: s.object("Additional field settings.", { maxLength: s.number("Maximum text length.") }, { required: [] }),
      },
      { required: [] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "get_labels",
    description: "List Apollo lists and their labels. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: s.requiredObject("Apollo lists.", {
      labels: s.array("All returned lists.", apolloRecord),
    }),
  }),
  defineProviderAction("apollo", {
    name: "update_list",
    description: "Rename an Apollo list or update its Book of Business setting. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "List changes.",
      {
        listId: s.nonEmptyString("List ID."),
        name: s.string("List name; required even when changing Book of Business."),
        bookOfBusiness: s.boolean("Whether this list is a Book of Business."),
      },
      { required: ["listId", "name"] },
    ),
    outputSchema: recordOutput("label"),
  }),
  defineProviderAction("apollo", {
    name: "list_notes",
    description: "List Apollo record notes using skip/limit pagination. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Note filters. Provide at least one contact, account, deal, calendar event or conversation relation.",
      {
        contactId: s.string("Contact ID."),
        accountId: s.string("Account ID."),
        opportunityId: s.string("Deal ID."),
        calendarEventId: s.string("Calendar event ID."),
        conversationId: s.string("Conversation ID."),
        conversationIds: idList("Conversation IDs."),
        contactIds: idList("Contact IDs."),
        startDate: s.date("Earliest note date."),
        sortByField: s.stringEnum("Sort field.", ["created_at", "updated_at"]),
        sortDirection: s.stringEnum("Sort direction.", ["asc", "desc"]),
        skip: s.integer("Number of notes to skip; defaults to 0.", { minimum: 0 }),
        limit: s.integer("Notes per request; defaults to 25, at most 100.", {
          minimum: 1,
          maximum: 100,
        }),
      },
      {
        required: [],
        anyOf: [
          "contactId",
          "accountId",
          "opportunityId",
          "calendarEventId",
          "conversationId",
          "conversationIds",
          "contactIds",
        ].map((field) => ({ required: [field] })),
      },
    ),
    outputSchema: listOutput("notes"),
  }),
  defineProviderAction("apollo", {
    name: "get_credit_usage_stats",
    description: "Get Apollo credit balances and current billing cycle. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: s.requiredObject("Apollo credit usage.", { usage: apolloRaw, raw: apolloRaw }),
  }),
  defineProviderAction("apollo", {
    name: "check_api_key_status",
    description:
      "Test the connected Apollo API key with the official auth health endpoint. Does not test access to every endpoint or plan feature. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: s.requiredObject("API key health.", {
      healthy: s.boolean("Whether Apollo reports a healthy service."),
      authenticated: s.boolean("Whether Apollo authenticated this API key."),
      raw: apolloRaw,
    }),
  }),
];
