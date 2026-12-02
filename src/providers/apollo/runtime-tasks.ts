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
  async create_task(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/tasks",
        method: "POST",
        body: taskBody(input.input),
      }),
      "task",
    );
  },
  async get_task(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/tasks/${apolloPathId(input.input.taskId, "taskId")}`,
      }),
      "task",
    );
  },
  async update_task(input, fetcher) {
    const f = input.input;
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/tasks/${apolloPathId(f.taskId, "taskId")}`,
        method: "PATCH",
        body: {
          ...taskBody(f),
          creator_id: f.creatorId,
          priority_cd: f.priorityCd,
          call_script: f.callScript,
          relevant_fields: f.relevantFields,
        },
      }),
      "task",
    );
  },
  async complete_task(input, fetcher) {
    return apolloRecordResult(
      await requestApolloRecord(input, fetcher, {
        path: `/api/v1/tasks/${apolloPathId(input.input.taskId, "taskId")}/complete`,
        method: "POST",
        body: { note: input.input.note },
      }),
      "task",
    );
  },
  async search_tasks(input, fetcher) {
    const f = input.input;
    return apolloListResult(
      await requestApolloRecord(input, fetcher, {
        path: "/api/v1/tasks/search",
        method: "POST",
        query: {
          "sort_by_field": optionalRawString(f.sortByField),
          "open_factor_names[]": optionalStringArray(f.openFactorNames),
          "page": optionalNumber(f.page),
          "per_page": optionalNumber(f.perPage),
        },
      }),
      "tasks",
    );
  },
};
