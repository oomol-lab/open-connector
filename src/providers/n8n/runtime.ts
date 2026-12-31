import type { CredentialValidationResult, ResolvedCredential } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";

import {
  compactObject,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalRawString,
  optionalString,
  optionalStringArray,
  requiredArray,
  requiredRawString,
  requiredRecord,
} from "../../core/cast.ts";
import {
  assertPublicHttpUrl,
  encodePathSegment,
  hasPathTraversalSegment,
  isPrivateNetworkAccessAllowed,
} from "../../core/request.ts";
import { isCloudflareWorkerRuntime } from "../../core/runtime-execution.ts";
import {
  providerInputError,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  readProviderErrorBody,
  readProviderJsonBody,
  runProviderRequest,
} from "../provider-runtime.ts";
import { credentialMetadata, credentialPage, credentialTestResult } from "./credential-responses.ts";

const n8nDiscoverPath = "/discover";
const n8nCredentialHelpUrl = "https://docs.n8n.io/api/authentication/";
const n8nExecutionJsonMaxResponseBytes = isCloudflareWorkerRuntime() ? undefined : 64 * 1024 * 1024;

type N8nRequestMode = "validate" | "execute";
type N8nHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type N8nActionHandler = (input: Record<string, unknown>, context: N8nActionContext) => Promise<unknown>;

export interface N8nActionContext {
  apiKey: string;
  apiBaseUrl: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}

interface N8nRequestOptions {
  context: N8nActionContext;
  path: string;
  mode: N8nRequestMode;
  method?: N8nHttpMethod;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

export const n8nActionHandlers: ProviderActionHandlers<"n8n", N8nActionHandler> = {
  list_workflows(input, context) {
    return requestN8nJson({
      context,
      path: "/workflows",
      query: buildWorkflowListQuery(input),
      mode: "execute",
    });
  },
  get_workflow(input, context) {
    return requestN8nJson({
      context,
      path: workflowPath(input),
      query: compactObject({
        excludePinnedData: optionalBoolean(input.excludePinnedData),
      }),
      mode: "execute",
    });
  },
  create_workflow(input, context) {
    return requestN8nJson({ context, path: "/workflows", method: "POST", body: input.workflow, mode: "execute" });
  },
  update_workflow(input, context) {
    return requestN8nJson({
      context,
      path: workflowPath(input),
      method: "PUT",
      query: { publishIfActive: optionalBoolean(input.publishIfActive) ?? false },
      body: input.workflow,
      mode: "execute",
    });
  },
  delete_workflow(input, context) {
    return requestN8nJson({ context, path: workflowPath(input), method: "DELETE", mode: "execute" });
  },
  async transfer_workflow(input, context) {
    await requestN8nJson({
      context,
      path: workflowPath(input) + "/transfer",
      method: "PUT",
      body: { destinationProjectId: requiredInputString(input.destinationProjectId, "destinationProjectId") },
      mode: "execute",
    });
    return {
      workflowId: requiredInputString(input.workflowId, "workflowId"),
      destinationProjectId: requiredInputString(input.destinationProjectId, "destinationProjectId"),
    };
  },
  get_workflow_history(input, context) {
    return requestN8nJson({
      context,
      path: workflowPath(input) + "/history",
      query: buildPaginationQuery(input),
      mode: "execute",
    });
  },
  get_workflow_version(input, context) {
    const version = requiredInputString(input.workflowVersionId, "workflowVersionId");
    return requestN8nJson({
      context,
      path: workflowPath(input) + "/versions/" + encodePathSegment(version),
      mode: "execute",
    });
  },
  get_workflow_dependencies(input, context) {
    return requestN8nJson({
      context,
      path: workflowPath(input) + "/dependencies",
      query: buildPaginationQuery(input),
      mode: "execute",
    });
  },
  publish_workflow(input, context) {
    return workflowCommand(input, context, "publish");
  },
  unpublish_workflow(input, context) {
    return workflowCommand(input, context, "unpublish");
  },
  get_workflow_publication_status(input, context) {
    return requestN8nJson({ context, path: workflowPath(input) + "/publication-status", mode: "execute" });
  },
  activate_workflow(input, context) {
    return workflowCommand(input, context, "activate");
  },
  deactivate_workflow(input, context) {
    return workflowCommand(input, context, "deactivate");
  },
  archive_workflow(input, context) {
    return workflowCommand(input, context, "archive");
  },
  unarchive_workflow(input, context) {
    return workflowCommand(input, context, "unarchive");
  },
  async list_credentials(input, context) {
    return credentialPage(
      await requestN8nJson({
        context,
        path: "/credentials",
        query: buildPaginationQuery(input),
        mode: "execute",
      }),
    );
  },
  async get_credential(input, context) {
    return credentialMetadata(await requestN8nJson({ context, path: credentialPath(input), mode: "execute" }));
  },
  get_credential_schema(input, context) {
    const type = requiredInputString(input.credentialTypeName, "credentialTypeName");
    return requestN8nJson({ context, path: "/credentials/schema/" + encodePathSegment(type), mode: "execute" });
  },
  get_credential_dependencies(input, context) {
    return requestN8nJson({
      context,
      path: credentialPath(input) + "/dependencies",
      query: buildPaginationQuery(input),
      mode: "execute",
    });
  },
  async create_credential(input, context) {
    return credentialMetadata(
      await requestN8nJson({
        context,
        path: "/credentials",
        method: "POST",
        body: input.credential,
        mode: "execute",
      }),
    );
  },
  async update_credential(input, context) {
    return credentialMetadata(
      await requestN8nJson({
        context,
        path: credentialPath(input),
        method: "PATCH",
        body: input.credential,
        mode: "execute",
      }),
    );
  },
  async test_credential(input, context) {
    return credentialTestResult(
      await requestN8nJson({
        context,
        path: credentialPath(input) + "/test",
        method: "POST",
        mode: "execute",
      }),
    );
  },
  async delete_credential(input, context) {
    return credentialMetadata(
      await requestN8nJson({
        context,
        path: credentialPath(input),
        method: "DELETE",
        mode: "execute",
      }),
    );
  },
  async transfer_credential(input, context) {
    await requestN8nJson({
      context,
      path: credentialPath(input) + "/transfer",
      method: "PUT",
      body: { destinationProjectId: requiredInputString(input.destinationProjectId, "destinationProjectId") },
      mode: "execute",
    });
    return {
      credentialId: requiredInputString(input.credentialId, "credentialId"),
      destinationProjectId: requiredInputString(input.destinationProjectId, "destinationProjectId"),
    };
  },
  list_executions(input, context) {
    return requestN8nJson({
      context,
      path: "/executions",
      query: buildExecutionListQuery(input),
      mode: "execute",
    });
  },
  get_execution(input, context) {
    return requestN8nJson({
      context,
      path: executionPath(input),
      query: compactObject({
        includeData: optionalBoolean(input.includeData),
        redactExecutionData: optionalBoolean(input.redactExecutionData),
        ignoreDataSizeLimit: optionalBoolean(input.ignoreDataSizeLimit),
      }),
      mode: "execute",
    });
  },
  async delete_execution(input, context) {
    const requestedId = executionPath(input).slice("/executions/".length);
    const payload = await requestN8nJson({
      context,
      path: "/executions/" + requestedId,
      method: "DELETE",
      mode: "execute",
    });
    if (!isPlainObject(payload)) return { id: requestedId };
    if (typeof payload.id === "number" && !Number.isSafeInteger(payload.id)) {
      return { ...payload, id: requestedId };
    }
    return payload;
  },
  retry_execution(input, context) {
    return requestN8nJson({
      context,
      path: executionPath(input) + "/retry",
      method: "POST",
      body: compactObject({
        loadWorkflow: optionalBoolean(input.loadWorkflow),
      }),
      mode: "execute",
    });
  },
  stop_execution(input, context) {
    return requestN8nJson({
      context,
      path: executionPath(input) + "/stop",
      method: "POST",
      mode: "execute",
    });
  },
  stop_executions(input, context) {
    return requestN8nJson({
      context,
      path: "/executions/stop",
      method: "POST",
      body: compactObject({
        status: requiredArray(input.status, "status", providerInputError),
        workflowId: input.workflowId === undefined ? undefined : requiredInputString(input.workflowId, "workflowId"),
        startedAfter: optionalString(input.startedAfter),
        startedBefore: optionalString(input.startedBefore),
      }),
      mode: "execute",
    });
  },
  list_tags(input, context) {
    return requestN8nJson({
      context,
      path: "/tags",
      query: buildPaginationQuery(input),
      mode: "execute",
    });
  },
  get_tag(input, context) {
    const tagId = requiredInputString(input.tagId, "tagId");
    return requestN8nJson({ context, path: "/tags/" + encodePathSegment(tagId), mode: "execute" });
  },
  create_tag(input, context) {
    return requestN8nJson({
      context,
      path: "/tags",
      method: "POST",
      body: {
        name: requiredInputString(input.name, "name"),
      },
      mode: "execute",
    });
  },
  update_tag(input, context) {
    const tagId = requiredInputString(input.tagId, "tagId");
    return requestN8nJson({
      context,
      path: `/tags/${encodeURIComponent(tagId)}`,
      method: "PUT",
      body: {
        name: requiredInputString(input.name, "name"),
      },
      mode: "execute",
    });
  },
  delete_tag(input, context) {
    const tagId = requiredInputString(input.tagId, "tagId");
    return requestN8nJson({
      context,
      path: `/tags/${encodeURIComponent(tagId)}`,
      method: "DELETE",
      mode: "execute",
    });
  },
  async get_workflow_tags(input, context) {
    return {
      tags: await requestN8nJson({
        context,
        path: workflowPath(input) + "/tags",
        mode: "execute",
      }),
    };
  },
  async update_workflow_tags(input, context) {
    return {
      tags: await requestN8nJson({
        context,
        path: workflowPath(input) + "/tags",
        method: "PUT",
        body: buildTagIdsBody(input.tagIds),
        mode: "execute",
      }),
    };
  },
  async get_execution_tags(input, context) {
    return {
      tags: await requestN8nJson({
        context,
        path: executionPath(input) + "/tags",
        mode: "execute",
      }),
    };
  },
  async update_execution_tags(input, context) {
    return {
      tags: await requestN8nJson({
        context,
        path: executionPath(input) + "/tags",
        method: "PUT",
        body: buildTagIdsBody(input.tagIds),
        mode: "execute",
      }),
    };
  },
  list_variables(input, context) {
    return requestN8nJson({
      context,
      path: "/variables",
      query: buildVariableListQuery(input),
      mode: "execute",
    });
  },
  async create_variable(input, context) {
    const body = compactObject({
      key: requiredInputString(input.key, "key"),
      value: requiredRawString(input.value, "value", providerInputError),
      projectId: optionalString(input.projectId),
    });
    const payload = await requestN8nJson({
      context,
      path: "/variables",
      method: "POST",
      body,
      mode: "execute",
    });
    return withFallbackObject(payload, body);
  },
  async update_variable(input, context) {
    const variableId = requiredInputString(input.variableId, "variableId");
    const body = {
      key: requiredInputString(input.key, "key"),
      value: requiredRawString(input.value, "value", providerInputError),
    };
    const payload = await requestN8nJson({
      context,
      path: `/variables/${encodeURIComponent(variableId)}`,
      method: "PUT",
      body,
      mode: "execute",
    });
    return withFallbackObject(payload, {
      id: variableId,
      ...body,
    });
  },
  async delete_variable(input, context) {
    const variableId = requiredInputString(input.variableId, "variableId");
    const payload = await requestN8nJson({
      context,
      path: `/variables/${encodeURIComponent(variableId)}`,
      method: "DELETE",
      mode: "execute",
    });
    return withFallbackObject(payload, { id: variableId });
  },
  list_data_tables(input, context) {
    return requestN8nJson({
      context,
      path: "/data-tables",
      query: buildDataTableListQuery(input),
      mode: "execute",
    });
  },
  create_data_table(input, context) {
    return requestN8nJson({
      context,
      path: "/data-tables",
      method: "POST",
      body: compactObject({
        name: requiredInputString(input.name, "name"),
        columns: requireArray(input.columns, "columns"),
        projectId: optionalString(input.projectId),
      }),
      mode: "execute",
    });
  },
  get_data_table(input, context) {
    return readDataTableMetadata(input, context, "table");
  },
  get_data_table_dependencies(input, context) {
    const tableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: "/data-tables/" + encodePathSegment(tableId) + "/dependencies",
      mode: "execute",
      query: buildPaginationQuery(input),
    });
  },
  update_data_table(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}`,
      method: "PATCH",
      body: {
        name: requiredInputString(input.name, "name"),
      },
      mode: "execute",
    });
  },
  async delete_data_table(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    const payload = await requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}`,
      method: "DELETE",
      mode: "execute",
    });
    return withFallbackObject(payload, { id: dataTableId });
  },
  list_data_table_columns(input, context) {
    return readDataTableMetadata(input, context, "columns");
  },
  create_data_table_column(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/columns`,
      method: "POST",
      body: compactObject({
        name: requiredInputString(input.name, "name"),
        type: requiredInputString(input.type, "type"),
        index: optionalInteger(input.index),
      }),
      mode: "execute",
    });
  },
  update_data_table_column(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    const columnId = requiredInputString(input.columnId, "columnId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/columns/${encodeURIComponent(columnId)}`,
      method: "PATCH",
      body: compactObject({
        name: optionalString(input.name),
        index: optionalInteger(input.index),
      }),
      mode: "execute",
    });
  },
  async delete_data_table_column(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    const columnId = requiredInputString(input.columnId, "columnId");
    const payload = await requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/columns/${encodeURIComponent(columnId)}`,
      method: "DELETE",
      mode: "execute",
    });
    return withFallbackObject(payload, { id: columnId });
  },
  list_data_table_rows(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/rows`,
      query: buildDataTableRowsQuery(input),
      mode: "execute",
    });
  },
  insert_data_table_rows(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/rows`,
      method: "POST",
      body: compactObject({
        data: requireArray(input.data, "data"),
        returnType: optionalString(input.returnType),
      }),
      mode: "execute",
    });
  },
  update_data_table_rows(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/rows/update`,
      method: "PATCH",
      body: compactObject({
        filter: input.filter,
        data: input.data,
        returnData: optionalBoolean(input.returnData),
        dryRun: optionalBoolean(input.dryRun),
      }),
      mode: "execute",
    });
  },
  upsert_data_table_row(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/rows/upsert`,
      method: "POST",
      body: compactObject({
        filter: input.filter,
        data: input.data,
        returnData: optionalBoolean(input.returnData),
        dryRun: optionalBoolean(input.dryRun),
      }),
      mode: "execute",
    });
  },
  delete_data_table_rows(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/rows/delete`,
      method: "DELETE",
      query: compactObject({
        filter: stringifyOptionalObject(input.filter),
        returnData: optionalBoolean(input.returnData),
        dryRun: optionalBoolean(input.dryRun),
      }),
      mode: "execute",
    });
  },
  clear_data_table_rows(input, context) {
    const dataTableId = requiredInputString(input.dataTableId, "dataTableId");
    return requestN8nJson({
      context,
      path: `/data-tables/${encodeURIComponent(dataTableId)}/rows/clear`,
      method: "DELETE",
      mode: "execute",
    });
  },
  list_test_runs(input, context) {
    return requestN8nJson({
      context,
      path: testRunPath(input),
      query: compactObject({
        status: optionalString(input.status),
        ...buildPaginationQuery(input),
      }),
      mode: "execute",
    });
  },
  create_test_run(input, context) {
    return requestN8nJson({ context, path: testRunPath(input), method: "POST", mode: "execute" });
  },
  get_test_run(input, context) {
    return requestN8nJson({ context, path: testRunPath(input, "run"), mode: "execute" });
  },
  list_test_cases(input, context) {
    return requestN8nJson({
      context,
      path: testRunPath(input, "run") + "/test-cases",
      query: buildPaginationQuery(input),
      mode: "execute",
    });
  },
  cancel_test_run(input, context) {
    return requestN8nJson({ context, path: testRunPath(input, "run") + "/cancel", method: "POST", mode: "execute" });
  },
  list_projects(input, context) {
    return requestN8nJson({ context, path: "/projects", query: buildPaginationQuery(input), mode: "execute" });
  },
  create_project(input, context) {
    return requestN8nJson({ context, path: "/projects", method: "POST", body: input.project, mode: "execute" });
  },
  async update_project(input, context) {
    const id = requiredInputString(input.projectId, "projectId");
    const project = requiredRecord(input.project, "project", providerInputError);
    const name = requiredInputString(project.name, "project.name");
    await requestN8nJson({
      context,
      path: "/projects/" + encodePathSegment(id),
      method: "PUT",
      body: { name },
      mode: "execute",
    });
    return { id, name };
  },
  async delete_project(input, context) {
    const id = requiredInputString(input.projectId, "projectId");
    await requestN8nJson({ context, path: "/projects/" + encodePathSegment(id), method: "DELETE", mode: "execute" });
    return { id };
  },
  list_project_users(input, context) {
    return requestN8nJson({
      context,
      path: projectPath(input) + "/users",
      query: buildPaginationQuery(input),
      mode: "execute",
    });
  },
  list_folders(input, context) {
    return requestN8nJson({
      context,
      path: projectPath(input) + "/folders",
      mode: "execute",
      query: {
        filter: stringifyOptionalObject(input.filter),
        select: JSON.stringify(optionalStringArray(input.select)),
        sortBy: optionalString(input.sortBy),
        skip: optionalInteger(input.skip),
        take: optionalInteger(input.take),
      },
    });
  },
  create_folder(input, context) {
    return requestN8nJson({
      context,
      path: projectPath(input) + "/folders",
      method: "POST",
      body: input.folder,
      mode: "execute",
    });
  },
  get_folder(input, context) {
    return requestN8nJson({ context, path: folderPath(input), mode: "execute" });
  },
  update_folder(input, context) {
    return requestN8nJson({ context, path: folderPath(input), method: "PATCH", body: input.folder, mode: "execute" });
  },
  async delete_folder(input, context) {
    const folderId = requiredInputString(input.folderId, "folderId");
    await requestN8nJson({
      context,
      path: projectPath(input) + "/folders/" + encodePathSegment(folderId),
      method: "DELETE",
      mode: "execute",
      query: {
        transferToFolderId:
          input.transferToFolderId === undefined
            ? undefined
            : requiredInputString(input.transferToFolderId, "transferToFolderId"),
      },
    });
    return { id: folderId };
  },
  list_users(input, context) {
    return requestN8nJson({
      context,
      path: "/users",
      mode: "execute",
      query: {
        ...buildPaginationQuery(input),
        projectId: optionalString(input.projectId),
        includeRole: optionalBoolean(input.includeRole),
      },
    });
  },
  get_user(input, context) {
    const userId = requiredInputString(input.userId, "userId");
    return requestN8nJson({
      context,
      path: "/users/" + encodePathSegment(userId),
      mode: "execute",
      query: { includeRole: optionalBoolean(input.includeRole) },
    });
  },
  list_community_packages(_input, context) {
    return requestN8nJson({ context, path: "/community-packages", mode: "execute" });
  },
  generate_audit(input, context) {
    return requestN8nJson({
      context,
      path: "/audit",
      method: "POST",
      mode: "execute",
      body: {
        additionalOptions: {
          categories: optionalStringArray(input.categories),
          daysAbandonedWorkflow: optionalInteger(input.daysAbandonedWorkflow),
        },
      },
    });
  },
  discover_capabilities(input, context) {
    return requestN8nJson({
      context,
      path: n8nDiscoverPath,
      mode: "execute",
      query: {
        include: optionalString(input.include),
        resource: optionalString(input.resource),
        operation: optionalString(input.operation),
      },
    });
  },
  get_insights_summary(input, context) {
    return requestN8nJson({
      context,
      path: "/insights/summary",
      query: compactObject({
        startDate: optionalString(input.startDate),
        endDate: optionalString(input.endDate),
        projectId: optionalString(input.projectId),
      }),
      mode: "execute",
    });
  },
};

export function createN8nActionContext(
  credential: Extract<ResolvedCredential, { authType: "api_key" }>,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): N8nActionContext {
  return {
    apiKey: credential.apiKey,
    apiBaseUrl: resolveN8nApiBaseUrl(credential),
    fetcher,
    signal,
  };
}

export async function validateN8nCredential(
  input: { apiKey: string; values: Record<string, string> },
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const instanceUrl = normalizeN8nInstanceUrl(input.values.instanceUrl);
  validatePublicN8nInstanceUrl(instanceUrl);
  const apiBaseUrl = buildN8nApiBaseUrl(instanceUrl);
  const discovery = await requestN8nJson({
    context: {
      apiKey: input.apiKey,
      apiBaseUrl,
      fetcher,
      signal,
    },
    path: n8nDiscoverPath,
    mode: "validate",
  });
  const host = new URL(instanceUrl).host;
  const data = optionalRecord(optionalRecord(discovery)?.data);

  return {
    profile: {
      accountId: `n8n:${instanceUrl}`,
      displayName: `n8n ${host}`,
    },
    grantedScopes: optionalStringArray(data?.scopes),
    metadata: compactObject({
      instanceUrl,
      apiBaseUrl,
      validationEndpoint: n8nDiscoverPath,
      credentialHelpUrl: n8nCredentialHelpUrl,
    }),
  };
}

/**
 * Normalize a user-supplied n8n instance URL to its canonical origin (+ base path)
 * form and reject unsafe targets.
 *
 * `allowPrivateNetwork` defaults to the deployment opt-in and may be passed
 * explicitly to pin the policy. With it off, public instances require HTTPS.
 * With it on, a self-hosted instance may be a plain-HTTP LAN/overlay target.
 * The shared guard decides which hosts are safe in both modes.
 */
function normalizeN8nInstanceUrl(
  input?: string,
  allowPrivateNetwork: boolean = isPrivateNetworkAccessAllowed(),
): string {
  const raw = input?.trim();
  if (!raw) {
    throw providerInputError("instanceUrl is required");
  }

  const withProtocol = raw.includes("://") ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw providerInputError("instanceUrl must be a valid URL");
  }

  // Checked ahead of the shared guard so a non-HTTP scheme keeps reporting the
  // n8n-specific message instead of the guard's generic "must use http or https".
  assertN8nInstanceProtocol(parsed, allowPrivateNetwork);
  if (parsed.username || parsed.password) {
    throw providerInputError("instanceUrl must not include URL credentials");
  }
  if (!parsed.hostname) {
    throw providerInputError("instanceUrl must include a host");
  }
  parsed = assertN8nInstanceTarget(parsed.href, allowPrivateNetwork);

  parsed.hash = "";
  parsed.search = "";
  const pathname = trimTrailingSlash(parsed.pathname);
  if (pathname === "/api/v1") {
    parsed.pathname = "/";
  } else if (pathname.endsWith("/api/v1")) {
    parsed.pathname = pathname.slice(0, pathname.length - "/api/v1".length) || "/";
  } else {
    parsed.pathname = pathname || "/";
  }

  const normalizedPath = trimTrailingSlash(parsed.pathname);
  if (!normalizedPath || normalizedPath === "/") {
    return parsed.origin;
  }
  return `${parsed.origin}${normalizedPath}`;
}

function buildN8nApiBaseUrl(instanceUrl: string): string {
  return `${trimTrailingSlash(instanceUrl)}/api/v1`;
}

function projectPath(input: Record<string, unknown>): string {
  return "/projects/" + encodePathSegment(requiredInputString(input.projectId, "projectId"));
}

function folderPath(input: Record<string, unknown>): string {
  return projectPath(input) + "/folders/" + encodePathSegment(requiredInputString(input.folderId, "folderId"));
}

function credentialPath(input: Record<string, unknown>): string {
  return "/credentials/" + encodePathSegment(requiredInputString(input.credentialId, "credentialId"));
}

function workflowPath(input: Record<string, unknown>): string {
  return "/workflows/" + encodePathSegment(requiredInputString(input.workflowId, "workflowId"));
}

function workflowCommand(
  input: Record<string, unknown>,
  context: N8nActionContext,
  command: "activate" | "publish" | "unpublish" | "deactivate" | "archive" | "unarchive",
): Promise<unknown> {
  return requestN8nJson({
    context,
    path: workflowPath(input) + "/" + command,
    method: "POST",
    body: command === "activate" || command === "publish" ? buildActivateWorkflowBody(input) : undefined,
    mode: "execute",
  });
}

function buildWorkflowListQuery(input: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
  const tags = readOptionalStringArray(input.tags);
  return compactObject({
    offset: optionalInteger(input.offset),
    active: optionalBoolean(input.active),
    isArchived: optionalBoolean(input.isArchived),
    includeParentFolder: optionalBoolean(input.includeParentFolder),
    sortBy: optionalString(input.sortBy),
    sortOrder: optionalString(input.sortOrder),
    customFields: stringifyOptionalObject(input.customFields),
    tags: tags ? tags.join(",") : undefined,
    name: optionalString(input.name),
    projectId: optionalString(input.projectId),
    excludePinnedData: optionalBoolean(input.excludePinnedData),
    ...buildPaginationQuery(input),
  });
}

function buildExecutionListQuery(
  input: Record<string, unknown>,
): Record<string, string | number | boolean | undefined> {
  return compactObject({
    includeData: optionalBoolean(input.includeData),
    redactExecutionData: optionalBoolean(input.redactExecutionData),
    status: optionalString(input.status),
    workflowId: optionalString(input.workflowId),
    projectId: optionalString(input.projectId),
    startedAfter: optionalString(input.startedAfter),
    startedBefore: optionalString(input.startedBefore),
    ignoreDataSizeLimit: optionalBoolean(input.ignoreDataSizeLimit),
    ...buildPaginationQuery(input),
  });
}

function buildVariableListQuery(input: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
  return compactObject({
    projectId: optionalString(input.projectId),
    state: optionalString(input.state),
    ...buildPaginationQuery(input),
  });
}

function buildDataTableListQuery(
  input: Record<string, unknown>,
): Record<string, string | number | boolean | undefined> {
  return compactObject({
    filter: stringifyOptionalObject(input.filter),
    sortBy: optionalString(input.sortBy),
    ...buildPaginationQuery(input),
  });
}

class DataTableIdFormatError extends ProviderRequestError {}

async function readDataTableMetadata(
  input: Record<string, unknown>,
  context: N8nActionContext,
  resource: "table" | "columns",
): Promise<unknown> {
  const id = requiredInputString(input.dataTableId, "dataTableId");
  const path = "/data-tables/" + encodePathSegment(id) + (resource === "columns" ? "/columns" : "");
  try {
    return await requestN8nJson({ context, path, mode: "execute" });
  } catch (error) {
    // Some instances list imported tables with IDs their newer path validator rejects.
    // Only recover metadata on that specific 400, never on access errors or mutations.
    if (!(error instanceof DataTableIdFormatError)) throw error;
    const page = await requestN8nJson({
      context,
      path: "/data-tables",
      query: buildDataTableListQuery({ filter: { id }, limit: 1 }),
      mode: "execute",
    });
    const rows = requiredArray(optionalRecord(page)?.data, "data tables", providerResponseError);
    const table = optionalRecord(rows[0]);
    if (rows.length !== 1 || table?.id !== id) throw error;
    if (resource === "table") return table;
    return requiredArray(table.columns, "data table columns", providerResponseError).map((column) => ({
      ...requiredResponseRecord(column, "data table column"),
      dataTableId: id,
    }));
  }
}

function buildDataTableRowsQuery(
  input: Record<string, unknown>,
): Record<string, string | number | boolean | undefined> {
  return compactObject({
    filter: stringifyOptionalObject(input.filter),
    sortBy: optionalString(input.sortBy),
    search: optionalString(input.search),
    ...buildPaginationQuery(input),
  });
}

function buildPaginationQuery(input: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
  return compactObject({
    limit: optionalInteger(input.limit),
    cursor: optionalString(input.cursor),
  });
}

function buildActivateWorkflowBody(input: Record<string, unknown>): Record<string, unknown> | undefined {
  const body = compactObject({
    versionId: input.versionId === undefined ? undefined : requiredInputString(input.versionId, "versionId"),
    name: optionalString(input.name),
    description: optionalString(input.description),
  });
  return Object.keys(body).length > 0 ? body : undefined;
}

function buildTagIdsBody(value: unknown): Array<{ id: string }> {
  return readOptionalStringArray(value)?.map((id) => ({ id })) ?? [];
}

function stringifyOptionalObject(value: unknown): string | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  return JSON.stringify(value);
}

async function requestN8nJson(input: N8nRequestOptions): Promise<unknown> {
  try {
    return await runProviderRequest({ signal: input.context.signal, label: "n8n" }, async (signal) => {
      const response = await n8nFetch(input, signal);
      if (!response.ok) {
        const payload = await readProviderErrorBody(response, "n8n", signal);
        throw createN8nError(response, payload, input.mode);
      }
      return readProviderJsonBody(response, {
        emptyBody: null,
        invalidJsonMessage: "n8n returned invalid JSON.",
        maxBytes: input.path.startsWith("/executions") ? n8nExecutionJsonMaxResponseBytes : undefined,
      });
    });
  } catch (error) {
    // Validation errors and transport diagnostics can echo the submitted secret fields.
    if (input.path.startsWith("/credentials") && input.method !== undefined && error instanceof ProviderRequestError) {
      throw new ProviderRequestError(
        error.status,
        `n8n credential request failed (HTTP ${error.status}).`,
        undefined,
        error.code,
      );
    }
    throw error;
  }
}

function n8nFetch(input: N8nRequestOptions, signal: AbortSignal): Promise<Response> {
  const url = buildN8nUrl(input.context.apiBaseUrl, input.path);
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }

  validatePublicN8nInstanceUrl(url.toString());
  const headers = new Headers({
    "accept": "application/json",
    "user-agent": providerUserAgent,
    "x-n8n-api-key": input.context.apiKey,
  });
  if (input.body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return input.context.fetcher(url, {
    method: input.method ?? "GET",
    headers,
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
    redirect: "manual",
    signal,
  });
}

function createN8nError(response: Response, payload: unknown, mode: N8nRequestMode): ProviderRequestError {
  const message =
    extractN8nErrorMessage(payload) ??
    optionalString(response.statusText) ??
    `n8n request failed with status ${response.status}`;
  if (response.status === 400 && message === 'request/params/dataTableId must match format "nanoid"') {
    return new DataTableIdFormatError(
      400,
      message + ". This n8n route requires a 16-character alphanumeric table ID.",
      payload,
    );
  }
  const invalidCredential = mode === "validate" && (response.status === 401 || response.status === 403);
  const status = invalidCredential || response.status === 404 || response.status === 409 ? 400 : response.status;
  return new ProviderRequestError(status, message, payload);
}

function extractN8nErrorMessage(payload: unknown): string | undefined {
  if (typeof payload === "string" && payload.trim()) {
    return payload;
  }
  const object = optionalRecord(payload);
  if (!object) {
    return undefined;
  }

  return optionalString(object.message) ?? optionalString(object.error);
}

export function resolveN8nApiBaseUrl(credential: Extract<ResolvedCredential, { authType: "api_key" }>): string {
  const apiBaseUrl = optionalString(credential.metadata.apiBaseUrl);
  if (apiBaseUrl) {
    return buildN8nApiBaseUrl(normalizeN8nInstanceUrl(apiBaseUrl));
  }

  const instanceUrl = optionalString(credential.values.instanceUrl) ?? optionalString(credential.metadata.instanceUrl);
  if (!instanceUrl) {
    throw new ProviderRequestError(401, "n8n connection is missing instanceUrl.");
  }
  return buildN8nApiBaseUrl(normalizeN8nInstanceUrl(instanceUrl));
}

function buildN8nUrl(apiBaseUrl: string, path: string): URL {
  if (hasPathTraversalSegment(path)) throw providerInputError("Invalid n8n resource path.");
  const base = apiBaseUrl.endsWith("/") ? apiBaseUrl : `${apiBaseUrl}/`;
  const relative = path.startsWith("/") ? path.slice(1) : path;
  return new URL(relative, base);
}

function readOptionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((item): item is string => typeof item === "string");
}

function executionPath(input: Record<string, unknown>): string {
  // n8n returns decimal strings. Never round-trip long IDs through a JS number.
  const value = input.executionId;
  const id = Number.isSafeInteger(value) ? String(value) : optionalRawString(value);
  if (!id || !/^0*[1-9][0-9]*$/.test(id)) {
    throw providerInputError("executionId must be a positive integer or decimal ID string.");
  }
  return "/executions/" + id;
}

function testRunPath(input: Record<string, unknown>, segment?: "run"): string {
  const workflowId = requiredInputString(input.workflowId, "workflowId");
  const path = "/workflows/" + encodePathSegment(workflowId) + "/test-runs";
  if (!segment) return path;
  return path + "/" + encodePathSegment(requiredInputString(input.runId, "runId"));
}

function requireArray(value: unknown, fieldName: string): unknown[] {
  if (!Array.isArray(value)) {
    throw providerInputError(`${fieldName} must be an array`);
  }
  return value;
}

function withFallbackObject(payload: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  if (isPlainObject(payload)) {
    return payload;
  }
  return fallback;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function trimTrailingSlash(value: string): string {
  let end = value.length;
  while (end > 1 && value[end - 1] === "/") {
    end -= 1;
  }
  return value.slice(0, end);
}

function validatePublicN8nInstanceUrl(instanceUrl: string): void {
  assertN8nInstanceTarget(instanceUrl, isPrivateNetworkAccessAllowed());
}

/**
 * Apply the shared SSRF egress policy to one n8n URL and return the guard's
 * normalized URL.
 *
 * The shared guard validates both the URL literal and its resolved addresses.
 */
function assertN8nInstanceTarget(value: string, allowPrivateNetwork: boolean): URL {
  const parsed = assertPublicHttpUrl(value, {
    fieldName: "instanceUrl",
    createError: providerInputError,
    allowPrivateNetwork,
  });
  assertN8nInstanceProtocol(parsed, allowPrivateNetwork);
  return parsed;
}

/**
 * n8n Cloud and any internet-exposed instance must be HTTPS. A self-hosted LAN or
 * overlay-network instance usually terminates plain HTTP, so `http:` is accepted
 * only under the deployment private-network opt-in.
 */
function assertN8nInstanceProtocol(url: URL, allowPrivateNetwork: boolean): void {
  if (url.protocol === "https:" || (url.protocol === "http:" && allowPrivateNetwork)) {
    return;
  }
  throw providerInputError("instanceUrl must use https");
}
