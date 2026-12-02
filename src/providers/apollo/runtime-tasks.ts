import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalNumber, optionalRawString, optionalStringArray } from "../../core/cast.ts";
import { apolloListResult, apolloPathId, apolloRecordResult, requestApolloRecord } from "./runtime-common.ts";

function taskBody(f: Record<string, unknown>) {
  return {
    user_id: f.userId,
    contact_id: f.contactId,
    type: f.type,
    priority: f.priority,
    status: f.status,
    due_at: f.dueAt,
    title: f.title,
    note: f.note,
  };
}

export const apolloTaskHandlers: Record<string, ApolloActionHandler> = {
  async create_task(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: "/api/v1/tasks",
        method: "POST",
        body: taskBody(input),
      }),
      "task",
    );
  },

  async get_task(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/tasks/${apolloPathId(input.taskId, "taskId")}`,
      }),
      "task",
    );
  },

  async update_task(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/tasks/${apolloPathId(input.taskId, "taskId")}`,
        method: "PATCH",
        body: {
          ...taskBody(input),
          creator_id: input.creatorId,
          priority_cd: input.priorityCd,
          call_script: input.callScript,
          relevant_fields: input.relevantFields,
        },
      }),
      "task",
    );
  },

  async complete_task(input, context) {
    return apolloRecordResult(
      await requestApolloRecord(context, {
        path: `/api/v1/tasks/${apolloPathId(input.taskId, "taskId")}/complete`,
        method: "POST",
        body: { note: input.note },
      }),
      "task",
    );
  },

  async search_tasks(input, context) {
    return apolloListResult(
      await requestApolloRecord(context, {
        path: "/api/v1/tasks/search",
        method: "POST",
        query: {
          "sort_by_field": optionalRawString(input.sortByField),
          "open_factor_names[]": optionalStringArray(input.openFactorNames),
          "page": optionalNumber(input.page),
          "per_page": optionalNumber(input.perPage),
        },
      }),
      "tasks",
    );
  },
};
