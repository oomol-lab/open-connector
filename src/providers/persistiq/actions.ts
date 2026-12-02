import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const pagination = {
  has_more: s.boolean("Whether more pages are available."),
  next_page: s.nullable(
    s.string("The upstream next-page URL, or null on the last page. Use its page number in the next call."),
  ),
  status: s.string("The upstream response status."),
  errors: s.array("Upstream error messages.", s.string("An upstream error message.")),
};
export const persistiqActions: readonly ActionDefinition[] = [
  defineProviderAction("persistiq", {
    name: "list_leads",
    operationType: "read",
    description: "List leads in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object(
      "List leads input.",
      {
        page: s.integer("Page number for pagination"),
        status: s.nonEmptyString("Filter by lead status name"),
        status_id: s.nonEmptyString("Filter by lead status ID"),
        updated_after: s.nonEmptyString("Filter leads updated after this ISO 8601 timestamp"),
        created_after: s.nonEmptyString("Filter leads created after this ISO 8601 timestamp"),
        email: s.nonEmptyString("Filter by lead email"),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject("The upstream leads response.", {
      ...pagination,
      leads: s.array("The returned leads.", s.looseObject("One leads record, including upstream fields.")),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "get_lead",
    operationType: "read",
    description: "Get a lead in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object(
      "Get a lead input.",
      { id: s.nonEmptyString("Lead hashed ID or email address") },
      { required: ["id"] },
    ),
    outputSchema: s.looseObject("The upstream lead response.", {
      status: s.string("The upstream response status."),
      error: s.nullable(s.looseObject("Upstream error details.")),
      lead: s.looseObject("The lead, including custom data fields."),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "create_lead",
    operationType: "write",
    description: "Create a lead in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object(
      "Create a lead input.",
      {
        dup: s.stringEnum('Duplicate handling: "update" or "skip"', ["update", "skip"]),
        creator_id: s.nonEmptyString("Hashed user ID of the lead creator"),
        lead: s.looseObject("Lead data fields (email, first_name, last_name, company_name, etc.)"),
      },
      { required: ["lead"] },
    ),
    outputSchema: s.looseObject("The upstream lead response.", {
      status: s.string("The upstream response status."),
      error: s.nullable(s.looseObject("Upstream error details.")),
      lead: s.looseObject("The lead, including custom data fields."),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "update_lead",
    operationType: "write",
    description: "Update a lead in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object(
      "Update a lead input.",
      {
        id: s.nonEmptyString("Lead hashed ID or email address"),
        status: s.nonEmptyString("Lead status name"),
        status_id: s.nonEmptyString("Lead status hashed ID"),
        owner_id: s.nonEmptyString("New owner (user) hashed ID"),
        bounced: s.boolean("Whether the lead email has bounced."),
        optedout: s.boolean("Whether the lead has opted out."),
        data: s.looseObject("Lead data fields to update"),
      },
      { required: ["id"] },
    ),
    outputSchema: s.looseObject("The upstream lead response.", {
      status: s.string("The upstream response status."),
      error: s.nullable(s.looseObject("Upstream error details.")),
      lead: s.looseObject("The lead, including custom data fields."),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "list_lead_fields",
    operationType: "read",
    description: "List lead fields in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object("List lead fields input.", {}, { required: [] }),
    outputSchema: s.looseObject("The upstream lead fields response.", {
      ...pagination,
      lead_fields: s.array(
        "The returned lead fields.",
        s.looseObject("One lead fields record, including upstream fields."),
      ),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "list_lead_statuses",
    operationType: "read",
    description: "List lead statuses in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object("List lead statuses input.", {}, { required: [] }),
    outputSchema: s.looseObject("The upstream lead statuses response.", {
      ...pagination,
      lead_statuses: s.array(
        "The returned lead statuses.",
        s.looseObject("One lead statuses record, including upstream fields."),
      ),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "list_users",
    operationType: "read",
    description: "List all users in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object("List all users input.", { page: s.integer("Page number for pagination") }, { required: [] }),
    outputSchema: s.looseObject("The upstream users response.", {
      ...pagination,
      users: s.array("The returned users.", s.looseObject("One users record, including upstream fields.")),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "list_tags",
    operationType: "read",
    description: "List tags in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object("List tags input.", { page: s.integer("Page number for pagination") }, { required: [] }),
    outputSchema: s.looseObject("The upstream tags response.", {
      ...pagination,
      tags: s.array("The returned tags.", s.looseObject("One tags record, including upstream fields.")),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "list_campaigns",
    operationType: "read",
    description: "List campaigns in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object(
      "List campaigns input.",
      {
        page: s.integer("Page number for pagination"),
        name: s.nonEmptyString("Filter by campaign name"),
        owner_id: s.nonEmptyString("Filter by owner (user) hashed ID"),
        lead_id: s.nonEmptyString("Filter campaigns containing this lead (hashed ID)"),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject("The upstream campaigns response.", {
      ...pagination,
      campaigns: s.array("The returned campaigns.", s.looseObject("One campaigns record, including upstream fields.")),
    }),
  }),
  defineProviderAction("persistiq", {
    name: "list_events",
    operationType: "read",
    description: "List events in PersistIQ.",
    requiredScopes: [],
    inputSchema: s.object(
      "List events input.",
      {
        page: s.integer("Page number for pagination"),
        group: s.nonEmptyString("Filter by event group"),
        campaign: s.nonEmptyString("Filter by campaign hashed ID"),
        lead: s.nonEmptyString("Filter by lead hashed ID"),
        user: s.nonEmptyString("Filter by user hashed ID"),
        start_at: s.nonEmptyString("Filter events after this ISO 8601 timestamp"),
        end_at: s.nonEmptyString("Filter events before this ISO 8601 timestamp"),
      },
      { required: [] },
    ),
    outputSchema: s.looseObject("The upstream events response.", {
      ...pagination,
      events: s.array("The returned events.", s.looseObject("One events record, including upstream fields.")),
    }),
  }),
];
