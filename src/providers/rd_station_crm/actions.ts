import type { ActionDefinition, ActionOperationType, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
type Fields = Record<string, JsonSchema>;
const id = (description: string) => s.string(description, { pattern: "^[0-9a-f]{24}$" });
const name = s.nonEmptyString("Record name.");
const owner_id = id("Responsible user ID.");
const organization_id = id("Associated organization ID.");
const deal_id = id("Associated deal ID.");
const stage_id = id("Pipeline stage ID.");
const custom_fields = s.record("Custom values keyed by field slug.", s.string("Custom field value."));
const contact = {
  name,
  job_title: s.string("Job title."),
  organization_id,
  emails: s.array("Contact emails.", s.requiredObject("Email entry.", { email: s.email("Email address.") })),
  phones: s.array(
    "Contact phones.",
    s.object(
      "Phone entry.",
      {
        phone: s.nonEmptyString("Phone number."),
        type: s.stringEnum("Phone type.", ["work", "fax", "home", "mobile"]),
      },
      { optional: ["type"] },
    ),
  ),
  whatsapp_username: s.string("WhatsApp username."),
  birthday: s.string("Birthday as YYYY-MM-DD. Use 0000-MM-DD for an unknown year.", {
    format: "date",
  }),
  social_profiles: s.array(
    "Social profiles.",
    s.requiredObject("Social profile.", {
      type: s.stringEnum("Network.", ["facebook", "linkedin", "skype"]),
      username: s.string("Username."),
    }),
  ),
  legal_bases: s.array(
    "Recorded legal bases.",
    s.requiredObject("Legal basis.", {
      category: s.stringEnum("Processing category.", ["communications"]),
      type: s.stringEnum("Basis for processing.", [
        "consent",
        "legitimate_interest",
        "pre_existent_contract",
        "judicial_process",
        "vital_interest",
        "public_interest",
      ]),
      status: s.stringEnum("Recorded decision.", ["granted", "declined"]),
    }),
  ),
  custom_fields,
};
const organization = {
  name,
  description: s.string("Organization description."),
  url: s.string("Company website."),
  address: s.object(
    "Company address.",
    {
      line: s.string("Street address."),
      latitude: s.string("Latitude."),
      longitude: s.string("Longitude."),
    },
    { required: [] },
  ),
  segment_ids: s.array("Market segments.", id("Segment ID.")),
  follower_ids: s.array("Following users.", id("Follower ID.")),
  owner_id,
  custom_fields,
};
const deal = {
  name,
  recurrence_price: s.number("Recurring price."),
  one_time_price: s.number("One-time price."),
  expected_close_date: s.string("Expected closing date.", { format: "date" }),
  rating: s.integer("Deal rating."),
  status: s.stringEnum("Deal status.", ["won", "lost", "ongoing", "paused"]),
  stage_id,
  owner_id,
  source_id: id("Lead source ID."),
  campaign_id: id("Campaign ID."),
  lost_reason_id: id("Reason for losing the deal."),
  organization_id,
  contact_ids: s.array("Associated contacts.", id("Contact ID.")),
  custom_fields,
};
const distribution_settings = s.object(
  "Deal assignment settings.",
  {
    stage_id,
    rule: s.object(
      "Assignment rule.",
      {
        type: s.stringEnum("Assignment target.", ["user", "team", "all", "all_users", "all_admins", "owner"]),
        id: id("User or team ID."),
        email: s.email("Assignee email."),
      },
      { required: ["type"] },
    ),
  },
  { required: [], minProperties: 1 },
);
const task = {
  name,
  description: s.string("Task details."),
  type: s.stringEnum("Task type.", ["call", "email", "meeting", "task", "lunch", "visit", "whatsapp"]),
  status: s.stringEnum("Task status.", ["open", "completed", "canceled"]),
  due_date: s.string("Due date and time with time zone.", { format: "date-time" }),
  created_by_id: id("Creator ID."),
  completed_by_id: id("User who completed the task."),
  deal_id,
  lead_id: id("Associated lead ID."),
  owner_ids: s.array("Assigned users.", id("Assignee ID.")),
};
const note = {
  description: { ...s.nonEmptyString("Note text."), maxLength: 524288 },
  user_id: id("Note author ID."),
};
const recordId = id("Record ID.");
const times = {
  created_at: s.string("Creation timestamp."),
  updated_at: s.string("Last update timestamp."),
};
function record(fields: Fields) {
  return s.looseObject("CRM record.", { id: recordId, ...fields });
}
const links = s.looseObject("Page navigation links.", {
  first: s.string("First page."),
  prev: s.string("Previous page."),
  self: s.string("Current page."),
  next: s.string("Next page."),
  last: s.string("Last page."),
});
function endpoint(
  name: string,
  description: string,
  operationType: ActionOperationType,
  method: "GET" | "POST" | "PUT",
  route: string,
  inputSchema: JsonSchema,
  outputSchema: JsonSchema,
) {
  const action = defineProviderAction("rd_station_crm", {
    name,
    description,
    operationType,
    requiredScopes: [],
    inputSchema,
    outputSchema,
  });
  return { action, method, route };
}

function list(
  resource: string,
  route: string,
  fields: Fields,
  sortKeys: string[],
  filter = true,
  parents: Fields = {},
) {
  const query: Fields = {
    ...parents,
    page: s.integer("Page number starting at 1.", { minimum: 1 }),
    page_size: s.integer("Records per page.", { minimum: 1 }),
  };
  if (filter) query.filter = s.nonEmptyString("RDQL filter expression for this resource.");
  if (sortKeys.length)
    query.sort = {
      ...s.record("Sort fields and directions.", s.stringEnum("Sort direction.", ["asc", "desc"])),
      propertyNames: { enum: sortKeys },
      minProperties: 1,
    };
  return endpoint(
    "list_" + resource,
    "List " + resource.replaceAll("_", " ") + " in RD Station CRM.",
    "read",
    "GET",
    route,
    s.object("List parameters.", query, { required: Object.keys(parents) }),
    s.looseObject(
      "One page of CRM records.",
      { data: s.array("Matching records.", record(fields)), links },
      { required: ["data"] },
    ),
  );
}

function family(
  resource: string,
  fields: Fields,
  sortKeys: string[],
  extraOutput: Fields = {},
  extraInput: Fields = {},
) {
  const route = resource + "s";
  const output = { ...fields, ...times, ...extraOutput };
  const result = s.looseObject("CRM response.", { data: record(output) }, { required: ["data"] });
  const writable = { ...fields, ...extraInput };
  const creation = { ...writable };
  if (resource === "deal") creation.status = s.stringEnum("Initial deal status.", ["ongoing"]);
  if (resource === "task") creation.status = s.stringEnum("Initial task status.", ["open"]);
  return [
    list(route, route, output, sortKeys),
    endpoint(
      "get_" + resource,
      "Get a CRM " + resource + " by ID.",
      "read",
      "GET",
      route + "/{id}",
      s.requiredObject("Record lookup.", { id: recordId }),
      result,
    ),
    endpoint(
      "create_" + resource,
      "Create a CRM " + resource + ".",
      "write",
      "POST",
      route,
      s.requiredObject("New record.", {
        data: s.object("Fields for the new record.", creation, {
          required: [],
          minProperties: 1,
          oneOf: resource === "task" ? [{ required: ["deal_id"] }, { required: ["lead_id"] }] : undefined,
        }),
      }),
      result,
    ),
    endpoint(
      "update_" + resource,
      resource === "task"
        ? "Update a CRM task by ID. To reopen a lead task, send only status set to open in data. Tasks on converted leads cannot be reopened. Deal tasks allow other changes in the same request."
        : "Update a CRM " + resource + " by ID.",
      resource === "task" ? "destructive" : "write",
      "PUT",
      route + "/{id}",
      s.requiredObject("Record update.", {
        id: recordId,
        data: s.object("Fields to change.", writable, { required: [], minProperties: 1 }),
      }),
      result,
    ),
  ];
}
const noteOutput = {
  ...note,
  registered_at: s.string("Registration timestamp."),
  pinned_at: s.string("Pin timestamp."),
  edited_by_id: id("Note editor ID."),
  edited_at: s.string("Last edit timestamp.", { format: "date-time" }),
};
interface Endpoint {
  action: ActionDefinition;
  method: string;
  route: string;
}
export const endpoints: Endpoint[] = [
  ...family("contact", contact, ["name", "created_at"]),
  ...family("organization", organization, ["name", "created_at", "updated_at"]),
  ...family(
    "deal",
    deal,
    ["name", "rating", "created_at", "updated_at", "closed_at"],
    {
      pipeline_id: id("Sales pipeline ID."),
      total_price: s.number("Total price."),
      closed_at: s.string("Closing timestamp."),
    },
    { distribution_settings },
  ),
  ...family("task", task, ["due_date", "deal_id", "lead_id", "completed_at", "updated_at"], {
    completed_at: s.string("Completion timestamp."),
  }),
  list("users", "users", { name, email: s.string("Email address."), phone: s.string("Phone number."), ...times }, []),
  list(
    "pipelines",
    "pipelines",
    {
      name,
      order: s.integer("Display order."),
      stage_ids: s.array("Pipeline stages.", stage_id),
      ...times,
    },
    ["order"],
    false,
  ),
  list(
    "stages",
    "pipelines/{pipeline_id}/stages",
    {
      name,
      order: s.integer("Display order."),
      description: s.string("Stage description."),
      objective: s.string("Stage objective."),
      ...times,
    },
    ["order"],
    false,
    { pipeline_id: id("Sales pipeline ID.") },
  ),
  list("deal_notes", "deals/{deal_id}/notes", noteOutput, ["registered_at"], true, { deal_id }),
  endpoint(
    "create_deal_note",
    "Add a note to a CRM deal.",
    "write",
    "POST",
    "deals/{deal_id}/notes",
    s.requiredObject("New deal note.", {
      deal_id,
      data: s.object("Note fields.", note, { required: ["description"] }),
    }),
    s.looseObject("CRM response.", { data: record(noteOutput) }, { required: ["data"] }),
  ),
];
export const actions: ActionDefinition[] = endpoints.map((entry) => entry.action);
