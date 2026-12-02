import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { listOutput, pageFields, recordOutput, stringList } from "./schemas.ts";
const fields = {
  userId: s.string("Task owner user ID."),
  contactId: s.string("Contact receiving the task action."),
  type: s.stringEnum("Task type.", [
    "call",
    "outreach_manual_email",
    "linkedin_step_connect",
    "linkedin_step_message",
    "linkedin_step_view_profile",
    "linkedin_step_interact_post",
    "action_item",
  ]),
  priority: s.stringEnum("Task priority; Apollo defaults to medium.", ["high", "medium", "low"]),
  status: s.string("Task status; use scheduled for future tasks."),
  dueAt: s.dateTime("Task due time including its timezone."),
  title: s.string("Task title."),
  note: s.string("Task instructions or notes."),
};
const taskId = s.nonEmptyString("Apollo task ID.");
export const apolloTaskActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_task",
    description: "Create an Apollo task for a contact and owner. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object("New task.", fields, {
      required: ["userId", "contactId", "type", "status", "dueAt"],
    }),
    outputSchema: recordOutput("task"),
  }),
  defineProviderAction("apollo", {
    name: "get_task",
    description: "Retrieve an Apollo task. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.requiredObject("Task lookup.", { taskId }),
    outputSchema: recordOutput("task"),
  }),
  defineProviderAction("apollo", {
    name: "update_task",
    description:
      "Update an Apollo task. For scheduled tasks, Apollo resets omitted priority to medium and creatorId to the acting user. Use complete_task to finish a task. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "Task changes.",
      {
        taskId,
        ...fields,
        creatorId: s.string("Creator ID to retain or assign for a scheduled task."),
        priorityCd: s.unknown("Numeric-coded priority for completed or skipped tasks."),
        callScript: s.string("Call talking points for a scheduled task."),
        relevantFields: stringList("Team-defined relevant field names."),
      },
      { required: ["taskId"] },
    ),
    outputSchema: recordOutput("task"),
  }),
  defineProviderAction("apollo", {
    name: "complete_task",
    description: "Mark an Apollo task completed, optionally adding a note. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object("Task completion.", { taskId, note: fields.note }, { required: ["taskId"] }),
    outputSchema: recordOutput("task"),
  }),
  defineProviderAction("apollo", {
    name: "search_tasks",
    description: "Search Apollo tasks and return one page with pagination metadata. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Task search.",
      {
        sortByField: s.string("Apollo task sort field."),
        openFactorNames: stringList("Apollo task search factors."),
        ...pageFields,
      },
      { required: [] },
    ),
    outputSchema: listOutput("tasks"),
  }),
];
