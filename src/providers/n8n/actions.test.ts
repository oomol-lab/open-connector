import type { ExecutionContext, ExecutionResult } from "../../core/types.ts";
import type { ProviderActionName } from "../provider-executors.ts";

import { Validator } from "@cfworker/json-schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { summarizeForRunLog } from "../../server/actions/run-log-summary.ts";
import { provider } from "./definition.ts";
import { credentialValidators, executors } from "./executors.ts";

const instanceUrl = "https://automation.example.com/team/api/v1/";
const context: ExecutionContext = {
  getCredential: async () => ({
    authType: "api_key",
    apiKey: "test-key",
    values: { instanceUrl },
    profile: { accountId: "n8n:test", displayName: "n8n test", grantedScopes: [] },
    metadata: {},
  }),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function run(name: ProviderActionName<"n8n">, input: unknown): Promise<ExecutionResult> {
  const action = provider.actions.find((item) => item.name === name)!;
  const result = await executeAction(action, executors[`n8n.${name}`], input, context);
  if (result.ok) expect(new Validator(action.outputSchema, "2020-12").validate(result.output).errors).toEqual([]);
  return result;
}

interface RequestCase {
  name: ProviderActionName<"n8n">;
  input: Record<string, unknown>;
  path: string;
  method?: string;
  query?: Record<string, string>;
  body?: unknown;
  status?: number;
  response?: unknown;
  output?: unknown;
}

async function checkRequest(test: RequestCase): Promise<void> {
  const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    test.response === undefined
      ? new Response(null, { status: test.status })
      : Response.json(test.response, { status: test.status }),
  );
  vi.stubGlobal("fetch", fetch);
  expect(await run(test.name, test.input)).toEqual({ ok: true, output: test.output ?? test.response });
  expect(fetch).toHaveBeenCalledTimes(1);
  const [target, init] = fetch.mock.calls[0]!;
  const request = new Request(target, init);
  const url = new URL(request.url);
  expect(url.origin + url.pathname).toBe(instanceUrl + test.path);
  expect(Object.fromEntries(url.searchParams)).toEqual(test.query ?? {});
  expect(request.method).toBe(test.method ?? "GET");
  expect(request.headers.get("x-n8n-api-key")).toBe("test-key");
  expect(request.headers.get("content-type")).toBe(test.body === undefined ? null : "application/json");
  expect(test.body === undefined ? await request.text() : await request.json()).toEqual(test.body ?? "");
}

const workflow = {
  name: "Example",
  nodes: [
    { name: "Start", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
    {
      name: "Step",
      type: "n8n-nodes-base.set",
      typeVersion: 3,
      position: [200, 0],
      parameters: { options: {}, assignments: { assignments: [] } },
    },
  ],
  connections: { Start: { main: [[{ node: "Step", type: "main", index: 0 }]] } },
  settings: { executionOrder: "v1" },
  parentFolderId: null,
};
const saved = { id: "wf", ...workflow };
const version = {
  workflowId: "wf",
  versionId: "v1",
  authors: "Test",
  name: null,
  description: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const pagination = { limit: 5, cursor: "next+/=" };
const pageQuery = { limit: "5", cursor: "next+/=" };
const dependencies = {
  data: [{ type: "parentWorkflow", id: "wf2", name: "Parent" }],
  nextCursor: null,
  inaccessibleCount: 2,
};
const metadata = { id: "c", name: "Analytics", type: "httpHeaderAuth" };
const table = {
  id: "imported",
  name: "Imported",
  columns: [{ id: "col", name: "value", type: "string", index: 0 }],
  projectId: "p",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
};
const tableFormatError = { message: 'request/params/dataTableId must match format "nanoid"' };
const tableId = "DataTableTest123";
const column = { ...table.columns[0]!, dataTableId: tableId };
const tableInput = { name: "Example", columns: [{ name: "value", type: "string" }] };
const row = { id: 1, value: "test", createdAt: table.createdAt, updatedAt: table.updatedAt };
const rowFilter = { filters: [{ columnName: "value", condition: "eq", value: "test" }] };
const tag = { id: "t", name: "a".repeat(24) };
const execution = { id: "9007199254740993", mode: "agent", startedAt: null, retryOf: "7", retrySuccessId: null };
const secret = "private-fixture-value";
const credential = {
  name: metadata.name,
  type: metadata.type,
  projectId: "p",
  data: { name: "X-Header", value: secret },
};
const unsafeResponse = { ...metadata, data: credential.data, token: secret, extra: { value: secret } };
const project = { name: "Team", description: "Automation", icon: { type: "emoji", value: "⚡" } };
const folder = { name: "Drafts", parentFolderId: "parent" };
const user = { id: "u", email: "name+team@example.com", firstName: null, lastName: null, role: "project:editor" };
const capabilities = {
  data: {
    scopes: ["workflow:read"],
    resources: {
      workflow: {
        operations: ["read"],
        endpoints: [{ method: "GET", path: "/workflows/{workflowId}", operationId: "getWorkflow" }],
      },
    },
  },
};

const insightsQuery = { startDate: "2026-01-01T00:00:00Z", endDate: "2026-01-02T00:00:00Z", projectId: "p" };
const cases: RequestCase[] = [
  {
    name: "list_executions",
    input: {
      includeData: false,
      startedAfter: "2026-01-01T00:00:00Z",
      startedBefore: "2026-01-02T00:00:00Z",
      ignoreDataSizeLimit: true,
    },
    path: "executions",
    query: {
      includeData: "false",
      startedAfter: "2026-01-01T00:00:00Z",
      startedBefore: "2026-01-02T00:00:00Z",
      ignoreDataSizeLimit: "true",
    },
    response: { data: [execution, { id: 11, retryOf: null, retrySuccessId: 10 }], nextCursor: null },
  },
  {
    name: "get_execution",
    input: { executionId: execution.id, includeData: false, ignoreDataSizeLimit: true },
    path: "executions/9007199254740993",
    query: { includeData: "false", ignoreDataSizeLimit: "true" },
    response: execution,
  },
  {
    name: "delete_execution",
    input: { executionId: execution.id },
    path: "executions/9007199254740993",
    method: "DELETE",
    response: execution,
  },
  {
    name: "delete_execution",
    input: { executionId: 7 },
    path: "executions/7",
    method: "DELETE",
    status: 204,
    output: { id: "7" },
  },
  {
    name: "stop_executions",
    input: { status: ["running"] },
    path: "executions/stop",
    method: "POST",
    body: { status: ["running"] },
    response: { stopped: 1 },
  },
  {
    name: "retry_execution",
    input: { executionId: "7" },
    path: "executions/7/retry",
    method: "POST",
    body: {},
    response: execution,
  },
  {
    name: "stop_execution",
    input: { executionId: 7 },
    path: "executions/7/stop",
    method: "POST",
    response: { mode: "manual", startedAt: "2026-01-01T00:00:00Z", finished: false, status: "canceled" },
  },
  {
    name: "stop_executions",
    input: {
      status: ["queued", "running"],
      workflowId: "wf",
      startedAfter: "2026-01-01T00:00:00Z",
      startedBefore: "2026-01-02T00:00:00Z",
    },
    path: "executions/stop",
    method: "POST",
    body: {
      status: ["queued", "running"],
      workflowId: "wf",
      startedAfter: "2026-01-01T00:00:00Z",
      startedBefore: "2026-01-02T00:00:00Z",
    },
    response: { stopped: 2 },
  },
  {
    name: "get_execution_tags",
    input: { executionId: "7" },
    path: "executions/7/tags",
    response: [],
    output: { tags: [] },
  },
  {
    name: "update_execution_tags",
    input: { executionId: "7", tagIds: ["t"] },
    path: "executions/7/tags",
    method: "PUT",
    body: [{ id: "t" }],
    response: [{ id: "t", name: "Test" }],
    output: { tags: [{ id: "t", name: "Test" }] },
  },
  {
    name: "list_data_tables",
    input: { limit: 1, filter: { id: table.id } },
    path: "data-tables",
    query: { limit: "1", filter: JSON.stringify({ id: table.id }) },
    response: { data: [table], nextCursor: null },
  },
  { name: "get_data_table", input: { dataTableId: table.id }, path: "data-tables/imported", response: table },
  {
    name: "create_data_table",
    input: tableInput,
    path: "data-tables",
    method: "POST",
    body: tableInput,
    response: { ...table, id: tableId, name: tableInput.name, sizeBytes: 0 },
  },
  {
    name: "update_data_table",
    input: { dataTableId: tableId, name: "Updated" },
    path: "data-tables/" + tableId,
    method: "PATCH",
    body: { name: "Updated" },
    response: { ...table, id: tableId, name: "Updated" },
  },
  {
    name: "delete_data_table",
    input: { dataTableId: tableId },
    path: "data-tables/" + tableId,
    method: "DELETE",
    status: 204,
    output: { id: tableId },
  },
  {
    name: "list_data_table_columns",
    input: { dataTableId: table.id },
    path: "data-tables/imported/columns",
    response: [{ ...table.columns[0], dataTableId: table.id }],
  },
  {
    name: "create_data_table_column",
    input: { dataTableId: tableId, name: "value", type: "string", index: 0 },
    path: "data-tables/" + tableId + "/columns",
    method: "POST",
    body: { name: "value", type: "string", index: 0 },
    response: column,
  },
  {
    name: "update_data_table_column",
    input: { dataTableId: tableId, columnId: column.id, name: "changed", index: 1 },
    path: "data-tables/" + tableId + "/columns/col",
    method: "PATCH",
    body: { name: "changed", index: 1 },
    response: { ...column, name: "changed", index: 1 },
  },
  {
    name: "delete_data_table_column",
    input: { dataTableId: tableId, columnId: column.id },
    path: "data-tables/" + tableId + "/columns/col",
    method: "DELETE",
    status: 204,
    output: { id: column.id },
  },
  {
    name: "list_data_table_rows",
    input: { dataTableId: tableId, filter: rowFilter, sortBy: "value:asc", ...pagination },
    path: "data-tables/" + tableId + "/rows",
    query: { filter: JSON.stringify(rowFilter), sortBy: "value:asc", ...pageQuery },
    response: { data: [row], nextCursor: null },
  },
  {
    name: "insert_data_table_rows",
    input: { dataTableId: tableId, data: [{ value: "test" }], returnType: "count" },
    path: "data-tables/" + tableId + "/rows",
    method: "POST",
    body: { data: [{ value: "test" }], returnType: "count" },
    response: { success: true, insertedRows: 1 },
  },
  {
    name: "insert_data_table_rows",
    input: { dataTableId: tableId, data: [{ value: null }], returnType: "id" },
    path: "data-tables/" + tableId + "/rows",
    method: "POST",
    body: { data: [{ value: null }], returnType: "id" },
    response: [{ id: 1 }],
  },
  {
    name: "update_data_table_rows",
    input: { dataTableId: tableId, data: { value: "new" }, filter: rowFilter, dryRun: true, returnData: true },
    path: "data-tables/" + tableId + "/rows/update",
    method: "PATCH",
    body: { data: { value: "new" }, filter: rowFilter, dryRun: true, returnData: true },
    response: [
      { ...row, dryRunState: "before" },
      { ...row, value: "new", dryRunState: "after" },
    ],
  },
  {
    name: "upsert_data_table_row",
    input: { dataTableId: tableId, data: { value: "test" }, filter: rowFilter, dryRun: false, returnData: true },
    path: "data-tables/" + tableId + "/rows/upsert",
    method: "POST",
    body: { data: { value: "test" }, filter: rowFilter, dryRun: false, returnData: true },
    response: [row],
  },
  {
    name: "delete_data_table_rows",
    input: { dataTableId: tableId, filter: rowFilter, returnData: true, dryRun: true },
    path: "data-tables/" + tableId + "/rows/delete",
    method: "DELETE",
    query: { filter: JSON.stringify(rowFilter), returnData: "true", dryRun: "true" },
    response: [
      { ...row, dryRunState: "before" },
      { ...row, dryRunState: "after" },
    ],
  },
  {
    name: "clear_data_table_rows",
    input: { dataTableId: tableId },
    path: "data-tables/" + tableId + "/rows/clear",
    method: "DELETE",
    response: { deletedCount: 3 },
  },
  {
    name: "list_test_runs",
    input: { workflowId: "wf", status: "completed", ...pagination },
    path: "workflows/wf/test-runs",
    query: { status: "completed", ...pageQuery },
    response: {
      data: [
        {
          id: "run",
          status: "completed",
          runAt: "2026-01-01T00:00:00Z",
          completedAt: "2026-01-01T00:01:00Z",
          metrics: {},
          errorCode: null,
          errorDetails: null,
          finalResult: "success",
          testCaseCount: 1,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:01:00Z",
        },
      ],
      nextCursor: null,
    },
  },
  {
    name: "create_test_run",
    input: { workflowId: "wf" },
    path: "workflows/wf/test-runs",
    method: "POST",
    response: { id: "run", status: "new", createdAt: "2026-01-01T00:00:00Z" },
  },
  {
    name: "get_test_run",
    input: { workflowId: "wf", runId: "run" },
    path: "workflows/wf/test-runs/run",
    response: {
      id: "run",
      status: "completed",
      runAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-01T00:01:00Z",
      metrics: {},
      errorCode: null,
      errorDetails: null,
      finalResult: "success",
      testCaseCount: 1,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:01:00Z",
    },
  },
  {
    name: "list_test_cases",
    input: { workflowId: "wf", runId: "run", ...pagination },
    path: "workflows/wf/test-runs/run/test-cases",
    query: pageQuery,
    response: {
      data: [
        {
          id: "case",
          status: "success",
          runAt: "2026-01-01T00:00:00Z",
          completedAt: "2026-01-01T00:01:00Z",
          metrics: {},
          errorCode: null,
          errorDetails: null,
          inputs: {},
          outputs: {},
          executionId: 12,
        },
      ],
      nextCursor: null,
    },
  },
  {
    name: "cancel_test_run",
    input: { workflowId: "wf", runId: "run" },
    path: "workflows/wf/test-runs/run/cancel",
    method: "POST",
    response: { id: "run", status: "cancelled" },
  },
  {
    name: "get_insights_summary",
    input: insightsQuery,
    path: "insights/summary",
    query: insightsQuery,
    response: {
      total: { value: 4, deviation: null, unit: "count" },
      failed: { value: 0, deviation: null, unit: "count" },
      failureRate: { value: 0, deviation: 0, unit: "ratio" },
      timeSaved: { value: 10, deviation: null, unit: "minute" },
      averageRunTime: { value: 160, deviation: null, unit: "millisecond" },
    },
  },
  {
    name: "list_workflows",
    input: {
      isArchived: false,
      offset: 10,
      includeParentFolder: true,
      sortBy: "updatedAt",
      sortOrder: "desc",
      customFields: { team: "api" },
      tags: ["a", "b"],
    },
    path: "workflows",
    query: {
      isArchived: "false",
      offset: "10",
      includeParentFolder: "true",
      sortBy: "updatedAt",
      sortOrder: "desc",
      customFields: '{"team":"api"}',
      tags: "a,b",
    },
    response: { data: [{ ...saved, settings: null, activeVersionId: null }], nextCursor: null },
  },
  {
    name: "get_workflow",
    input: { workflowId: "wf", excludePinnedData: true },
    path: "workflows/wf",
    query: { excludePinnedData: "true" },
    response: saved,
  },
  {
    name: "create_workflow",
    input: { workflow: { ...workflow, projectId: "p" } },
    path: "workflows",
    method: "POST",
    body: { ...workflow, projectId: "p" },
    response: { ...saved, active: false, activeVersionId: null },
  },
  {
    name: "update_workflow",
    input: { workflowId: "w/f #1", workflow },
    path: "workflows/w%2Ff%20%231",
    method: "PUT",
    query: { publishIfActive: "false" },
    body: workflow,
    response: { ...saved, active: true, versionId: "draft", activeVersionId: "live" },
  },
  {
    name: "update_workflow",
    input: { workflowId: "wf", workflow, publishIfActive: true },
    path: "workflows/wf",
    method: "PUT",
    query: { publishIfActive: "true" },
    body: workflow,
    response: { ...saved, active: true, versionId: "new", activeVersionId: "new" },
  },
  { name: "delete_workflow", input: { workflowId: "wf" }, path: "workflows/wf", method: "DELETE", response: saved },
  {
    name: "transfer_workflow",
    input: { workflowId: "wf", destinationProjectId: "p2" },
    path: "workflows/wf/transfer",
    method: "PUT",
    body: { destinationProjectId: "p2" },
    status: 204,
    output: { workflowId: "wf", destinationProjectId: "p2" },
  },
  {
    name: "get_workflow_history",
    input: { workflowId: "wf", ...pagination },
    path: "workflows/wf/history",
    query: pageQuery,
    response: { data: [version], nextCursor: "more" },
  },
  {
    name: "get_workflow_version",
    input: { workflowId: "wf", workflowVersionId: "v/1" },
    path: "workflows/wf/versions/v%2F1",
    response: { ...version, nodes: workflow.nodes, connections: workflow.connections },
  },
  {
    name: "get_workflow_dependencies",
    input: { workflowId: "wf", ...pagination },
    path: "workflows/wf/dependencies",
    query: pageQuery,
    response: dependencies,
  },
  {
    name: "publish_workflow",
    input: { workflowId: "wf", versionId: "v1", name: "Release" },
    path: "workflows/wf/publish",
    method: "POST",
    body: { versionId: "v1", name: "Release" },
    response: saved,
  },
  {
    name: "unpublish_workflow",
    input: { workflowId: "wf" },
    path: "workflows/wf/unpublish",
    method: "POST",
    response: saved,
  },
  {
    name: "get_workflow_publication_status",
    input: { workflowId: "wf" },
    path: "workflows/wf/publication-status",
    response: {
      status: "published",
      versionId: "v1",
      liveVersionId: "v1",
      pendingVersionId: null,
      errorMessage: null,
      triggers: [{ nodeId: "node", status: "activated", errorMessage: null }],
    },
  },
  {
    name: "activate_workflow",
    input: { workflowId: "wf" },
    path: "workflows/wf/activate",
    method: "POST",
    response: saved,
  },
  {
    name: "deactivate_workflow",
    input: { workflowId: "wf" },
    path: "workflows/wf/deactivate",
    method: "POST",
    response: saved,
  },
  {
    name: "archive_workflow",
    input: { workflowId: "wf" },
    path: "workflows/wf/archive",
    method: "POST",
    response: { ...saved, isArchived: true },
  },
  {
    name: "unarchive_workflow",
    input: { workflowId: "wf" },
    path: "workflows/wf/unarchive",
    method: "POST",
    response: { ...saved, isArchived: false },
  },
  {
    name: "list_variables",
    input: { ...pagination, state: "empty" },
    path: "variables",
    query: { ...pageQuery, state: "empty" },
    response: { data: [{ id: "v", key: "EMPTY", value: "" }], nextCursor: null },
  },
  {
    name: "create_variable",
    input: { key: "EMPTY", value: "" },
    path: "variables",
    method: "POST",
    body: { key: "EMPTY", value: "" },
    status: 201,
    output: { key: "EMPTY", value: "" },
  },
  {
    name: "update_variable",
    input: { variableId: "v", key: "PREFIX", value: " a " },
    path: "variables/v",
    method: "PUT",
    body: { key: "PREFIX", value: " a " },
    status: 204,
    output: { id: "v", key: "PREFIX", value: " a " },
  },
  {
    name: "delete_variable",
    input: { variableId: "v" },
    path: "variables/v",
    method: "DELETE",
    status: 204,
    output: { id: "v" },
  },
  { name: "list_tags", input: pagination, path: "tags", query: pageQuery, response: { data: [tag], nextCursor: null } },
  { name: "get_tag", input: { tagId: "t?" }, path: "tags/t%3F", response: { id: "t?", name: "API" } },
  {
    name: "create_tag",
    input: { name: tag.name },
    path: "tags",
    method: "POST",
    body: { name: tag.name },
    response: tag,
  },
  {
    name: "update_tag",
    input: { tagId: tag.id, name: tag.name },
    path: "tags/t",
    method: "PUT",
    body: { name: tag.name },
    response: tag,
  },
  { name: "delete_tag", input: { tagId: tag.id }, path: "tags/t", method: "DELETE", response: tag },
  {
    name: "get_workflow_tags",
    input: { workflowId: "wf" },
    path: "workflows/wf/tags",
    response: [tag],
    output: { tags: [tag] },
  },
  {
    name: "update_workflow_tags",
    input: { workflowId: "wf", tagIds: [tag.id] },
    path: "workflows/wf/tags",
    method: "PUT",
    body: [{ id: tag.id }],
    response: [tag],
    output: { tags: [tag] },
  },
  {
    name: "update_workflow_tags",
    input: { workflowId: "wf", tagIds: [] },
    path: "workflows/wf/tags",
    method: "PUT",
    body: [],
    response: [],
    output: { tags: [] },
  },
  {
    name: "get_data_table_dependencies",
    input: { dataTableId: "t", ...pagination },
    path: "data-tables/t/dependencies",
    query: pageQuery,
    response: dependencies,
  },

  {
    name: "list_credentials",
    input: pagination,
    path: "credentials",
    query: pageQuery,
    response: {
      data: [{ ...unsafeResponse, shared: [{ id: "p", token: secret }] }],
      nextCursor: "next",
      debug: secret,
    },
    output: { data: [{ ...metadata, shared: [{ id: "p" }] }], nextCursor: "next" },
  },
  {
    name: "get_credential",
    input: { credentialId: "c" },
    path: "credentials/c",
    response: unsafeResponse,
    output: metadata,
  },
  {
    name: "create_credential",
    input: { credential },
    path: "credentials",
    method: "POST",
    body: credential,
    response: unsafeResponse,
    output: metadata,
  },
  {
    name: "update_credential",
    input: { credentialId: "c", credential: { data: { value: secret }, isPartialData: true } },
    path: "credentials/c",
    method: "PATCH",
    body: { data: { value: secret }, isPartialData: true },
    response: unsafeResponse,
    output: metadata,
  },
  {
    name: "update_credential",
    input: { credentialId: "c", credential: { description: null } },
    path: "credentials/c",
    method: "PATCH",
    body: { description: null },
    response: { ...metadata, description: null },
  },
  {
    name: "update_credential",
    input: { credentialId: "c", credential: { isGlobal: true, isResolvable: false } },
    path: "credentials/c",
    method: "PATCH",
    body: { isGlobal: true, isResolvable: false },
    response: { ...metadata, isGlobal: true, isResolvable: false },
  },
  {
    name: "delete_credential",
    input: { credentialId: "c" },
    path: "credentials/c",
    method: "DELETE",
    response: unsafeResponse,
    output: metadata,
  },
  {
    name: "transfer_credential",
    input: { credentialId: "c", destinationProjectId: "p2" },
    path: "credentials/c/transfer",
    method: "PUT",
    body: { destinationProjectId: "p2" },
    status: 204,
    output: { credentialId: "c", destinationProjectId: "p2" },
  },
  {
    name: "test_credential",
    input: { credentialId: "c" },
    path: "credentials/c/test",
    method: "POST",
    response: { status: "Error", message: secret },
    output: { status: "Error" },
  },
  {
    name: "get_credential_schema",
    input: { credentialTypeName: "type/name" },
    path: "credentials/schema/type%2Fname",
    response: {
      type: "object",
      properties: { apiKey: { type: "string" } },
      additionalProperties: false,
      required: ["apiKey"],
    },
  },
  {
    name: "get_credential_dependencies",
    input: { credentialId: "c", ...pagination },
    path: "credentials/c/dependencies",
    query: pageQuery,
    response: dependencies,
  },
  {
    name: "list_projects",
    input: pagination,
    path: "projects",
    query: pageQuery,
    response: { data: [{ ...project, id: "p" }], nextCursor: null },
  },
  {
    name: "create_project",
    input: { project },
    path: "projects",
    method: "POST",
    body: project,
    status: 201,
    response: { ...project, id: "p", role: "project:admin" },
  },
  {
    name: "update_project",
    input: { projectId: "p", project: { name: "Changed" } },
    path: "projects/p",
    method: "PUT",
    body: { name: "Changed" },
    status: 204,
    output: { id: "p", name: "Changed" },
  },
  {
    name: "delete_project",
    input: { projectId: "p" },
    path: "projects/p",
    method: "DELETE",
    status: 204,
    output: { id: "p" },
  },
  {
    name: "list_project_users",
    input: { projectId: "p", ...pagination },
    path: "projects/p/users",
    query: pageQuery,
    response: { data: [user], nextCursor: null },
  },

  {
    name: "list_folders",
    input: {
      projectId: "personal",
      filter: { name: "a & b", tags: ["t"] },
      select: ["id", "name"],
      sortBy: "name:asc",
      skip: 0,
      take: 10,
    },
    path: "projects/personal/folders",
    query: {
      filter: '{"name":"a & b","tags":["t"]}',
      select: '["id","name"]',
      sortBy: "name:asc",
      skip: "0",
      take: "10",
    },
    response: { count: 1, data: [{ id: "f", name: "a & b" }] },
  },
  {
    name: "create_folder",
    input: { projectId: "p", folder },
    path: "projects/p/folders",
    method: "POST",
    body: folder,
    status: 201,
    response: { id: "f", ...folder },
  },
  {
    name: "get_folder",
    input: { projectId: "p/a", folderId: "f?1" },
    path: "projects/p%2Fa/folders/f%3F1",
    response: { id: "f", ...folder, totalSubFolders: 0, totalWorkflows: 2 },
  },
  {
    name: "update_folder",
    input: { projectId: "p", folderId: "f", folder: { parentFolderId: "new" } },
    path: "projects/p/folders/f",
    method: "PATCH",
    body: { parentFolderId: "new" },
    response: { id: "f", name: "Drafts", parentFolderId: "new" },
  },
  {
    name: "delete_folder",
    input: { projectId: "p", folderId: "f", transferToFolderId: "f2" },
    path: "projects/p/folders/f",
    method: "DELETE",
    query: { transferToFolderId: "f2" },
    status: 204,
    output: { id: "f" },
  },

  {
    name: "list_users",
    input: { projectId: "p", includeRole: false, ...pagination },
    path: "users",
    query: { projectId: "p", includeRole: "false", ...pageQuery },
    response: { data: [user], nextCursor: null },
  },
  {
    name: "get_user",
    input: { userId: user.email, includeRole: true },
    path: "users/name%2Bteam%40example.com",
    query: { includeRole: "true" },
    response: user,
  },
  {
    name: "list_community_packages",
    input: {},
    path: "community-packages",
    response: [{ packageName: "test", installedVersion: "1.0.0", installedNodes: [] }],
  },
  {
    name: "generate_audit",
    input: { categories: ["credentials", "nodes"], daysAbandonedWorkflow: 30 },
    path: "audit",
    method: "POST",
    body: { additionalOptions: { categories: ["credentials", "nodes"], daysAbandonedWorkflow: 30 } },
    response: { "Nodes Risk Report": { risk: "nodes", sections: [] } },
  },
  { name: "generate_audit", input: {}, path: "audit", method: "POST", body: { additionalOptions: {} }, response: [] },
  {
    name: "discover_capabilities",
    input: { include: "schemas", resource: "workflow", operation: "read" },
    path: "discover",
    query: { include: "schemas", resource: "workflow", operation: "read" },
    response: capabilities,
  },
];

describe("n8n public API", () => {
  it("keeps catalog policies and executable actions aligned", () => {
    expect(provider.actions.map(({ id }) => id).sort()).toEqual(Object.keys(executors).sort());
    expect(new Set(cases.map(({ name }) => name))).toEqual(new Set(provider.actions.map(({ name }) => name)));
    for (const action of provider.actions) {
      if (action.name.startsWith("delete_") || action.name === "unpublish_workflow")
        expect(action.operationType).toBe("destructive");
      if (!["discover_capabilities", "get_credential_schema"].includes(action.name))
        expect(action.requiredScopes).toHaveLength(1);
    }
  });

  it.each(cases)("routes $name to $path with the public API contract", checkRequest);

  it("replaces an unsafe numeric delete response ID with the requested decimal ID", async () => {
    const fetch = vi.fn(
      async () =>
        new Response('{"id":9007199254740993,"status":"success"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await run("delete_execution", { executionId: "9007199254740993" })).toEqual({
      ok: true,
      output: { id: "9007199254740993", status: "success" },
    });
  });

  it.each(["get_data_table", "list_data_table_columns"] as const)(
    "recovers %s for imported IDs only after a path format rejection",
    async (name) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json(tableFormatError, { status: 400 }))
        .mockResolvedValueOnce(Response.json({ data: [table], nextCursor: null }));
      vi.stubGlobal("fetch", fetch);
      const result = await run(name, { dataTableId: table.id });
      expect(result).toEqual({
        ok: true,
        output: name === "get_data_table" ? table : [{ ...table.columns[0], dataTableId: table.id }],
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      const [url, init] = fetch.mock.calls[1]!;
      expect(init.method).toBe("GET");
      expect(url.pathname).toBe("/team/api/v1/data-tables");
      expect(Object.fromEntries(url.searchParams)).toEqual({ limit: "1", filter: JSON.stringify({ id: table.id }) });
    },
  );

  it.each([
    { status: 400, message: "Invalid filter" },
    { status: 401, ...tableFormatError },
    { status: 403, ...tableFormatError },
    { status: 404, ...tableFormatError },
    { status: 429, ...tableFormatError },
  ])("does not fall back for an unrelated data table error ($status)", async ({ status, message }) => {
    const fetch = vi.fn(async () => Response.json({ message }, { status }));
    vi.stubGlobal("fetch", fetch);
    expect((await run("get_data_table", { dataTableId: table.id })).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([{ data: [] }, { data: [{ ...table, id: "other" }] }, { data: [table, table] }])(
    "never substitutes a different table when a filtered lookup is missing or ambiguous",
    async (page) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json(tableFormatError, { status: 400 }))
        .mockResolvedValueOnce(Response.json({ ...page, nextCursor: null }));
      vi.stubGlobal("fetch", fetch);
      const result = await run("get_data_table", { dataTableId: table.id });
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it("does not retry mutations or recover rows and dependencies from metadata", async () => {
    const fetch = vi.fn(async () => Response.json(tableFormatError, { status: 400 }));
    vi.stubGlobal("fetch", fetch);
    const input = { dataTableId: table.id };
    const names: ProviderActionName<"n8n">[] = [
      "delete_data_table",
      "list_data_table_rows",
      "get_data_table_dependencies",
    ];
    for (const name of names) {
      expect(await run(name, input)).toMatchObject({
        ok: false,
        error: { code: "invalid_input", message: expect.stringContaining("16-character") },
      });
    }
    expect(fetch).toHaveBeenCalledTimes(names.length);
  });

  it("reports the scopes actually returned by discover, including unknown values", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: { scopes: ["workflow:list", "other:future"] } }));
    const result = await credentialValidators.apiKey!({ apiKey: "test-key", values: { instanceUrl } }, { fetcher });
    expect(result).toMatchObject({ grantedScopes: ["workflow:list", "other:future"] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("leaves unknown scopes unspecified on instances without a scope list", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: { resources: {} } }));
    const result = await credentialValidators.apiKey!({ apiKey: "test-key", values: { instanceUrl } }, { fetcher });
    expect(result?.grantedScopes).toBeUndefined();
  });

  it("does not follow redirects carrying a credential write", async () => {
    const fetch = vi.fn(
      async () => new Response(null, { status: 307, headers: { location: "https://redirect.example.com/" } }),
    );
    vi.stubGlobal("fetch", fetch);
    const result = await run("create_credential", { credential });
    expect(result.error?.code).toBe("provider_error");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps write-only data out of audit summaries even for arbitrary field names", () => {
    expect(summarizeForRunLog({ credential })).toEqual({ credential: "[redacted]" });
  });

  it.each([400, 401, 403, 404, 409, 422, 429, 500])(
    "does not echo secrets on credential failure (%i)",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json({ message: "Rejected " + secret, body: credential }, { status, statusText: secret }),
        ),
      );
      const result = await run("create_credential", { credential });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(result.error?.code).toBe(
        status === 401 || status === 403
          ? "authorization_failed"
          : status === 429
            ? "rate_limited"
            : status === 500
              ? "provider_error"
              : "invalid_input",
      );
    },
  );

  it("does not expose credential request diagnostics on transport or parsing failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(new Error(secret)).mockResolvedValueOnce(new Response(secret)),
    );
    for (let i = 0; i < 2; i++) {
      const result = await run("create_credential", { credential });
      expect(result.error?.code).toBe("provider_error");
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });

  it("preserves workflow publish failures without retrying the saved update", async () => {
    const payload = { message: "Draft saved; missing workflow:activate", versionId: "draft" };
    const fetcher = vi.fn(async () => Response.json(payload, { status: 403 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await run("update_workflow", { workflowId: "w", workflow, publishIfActive: true })).toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: payload.message, details: { status: 403, details: payload } },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  const invalid: Array<[ProviderActionName<"n8n">, Record<string, unknown>]> = [
    ["transfer_workflow", { workflowId: "wf" }],
    ["transfer_credential", { credentialId: "c" }],
    ["stop_executions", { status: [] }],
    ["stop_executions", { status: ["running"], workflowId: "" }],
    ["stop_executions", { status: ["running"], workflowId: "   " }],
    ["delete_data_table_rows", { dataTableId: tableId }],
    ["list_test_runs", { status: "completed" }],
    ["get_test_run", { workflowId: "wf" }],
    ["list_test_cases", { workflowId: "wf", runId: "run", limit: 0 }],
    ["cancel_test_run", { workflowId: "wf" }],
    ["create_tag", { name: "a".repeat(25) }],
    ["update_tag", { tagId: "t", name: "a".repeat(25) }],
    ["create_tag", { name: "  " }],
    ["update_tag", { tagId: "t", name: "  " }],
    ["create_data_table", { name: "t", columns: [{ name: "bad name", type: "string" }] }],
    ["create_data_table", { name: "t", columns: [{ name: "valid", type: "json" }] }],
    ["insert_data_table_rows", { dataTableId: tableId, data: [{ value: ["invalid"] }] }],
    ["update_data_table_rows", { dataTableId: tableId, data: {}, filter: rowFilter }],
    ["upsert_data_table_row", { dataTableId: tableId, data: {}, filter: rowFilter }],
    ["get_execution", { executionId: 0 }],
    ["get_execution", { executionId: "000" }],
    ["get_execution", { executionId: Number.MAX_SAFE_INTEGER + 1 }],
    ["get_execution", { executionId: "1e5" }],
    ["stop_executions", { status: ["completed"] }],
    ["retry_execution", { executionId: "7/stop" }],
    ["stop_execution", { executionId: -1 }],
    ["create_workflow", { workflow: { name: "Missing graph" } }],
    ["update_workflow", { workflowId: "wf", workflow: { ...workflow, active: true } }],
    ["update_workflow", { workflowId: "wf", workflow: { ...workflow, projectId: "other" } }],
    ["delete_workflow", { workflowId: ".." }],
    ["publish_workflow", { workflowId: "wf", versionId: "  " }],
    ["get_workflow_version", { workflowId: "wf", workflowVersionId: "../x" }],
    ["get_workflow_dependencies", { workflowId: "wf", limit: 251 }],
    ["list_credentials", { projectId: "p" }],
    ["create_credential", { credential: { name: "n", type: "t" } }],
    ["create_credential", { credential: { ...credential, isGlobal: true } }],
    ["update_credential", { credentialId: "c", credential: {} }],
    ["update_credential", { credentialId: "c", credential: { isPartialData: true } }],
    ["update_credential", { credentialId: "c", credential: { type: "new" } }],
    ["create_project", { project: {} }],
    ["update_folder", { projectId: "p", folderId: "f", folder: {} }],
    ["delete_folder", { projectId: "p", folderId: "f", transferToFolderId: "  " }],
    ["list_folders", { projectId: "p", select: ["invalid"] }],
    ["generate_audit", { categories: ["invalid"] }],
    ["discover_capabilities", { include: "all" }],
  ];
  it.each(invalid)("rejects invalid %s input before sending a request", async (name, input) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await run(name, input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetch).not.toHaveBeenCalled();
  });
});
