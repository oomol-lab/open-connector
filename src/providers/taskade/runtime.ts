import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  requiredRawString,
} from "../../core/cast.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const taskadeApiBaseUrl = "https://www.taskade.com/api/v2";

const validationPath = "/listSpaces";
const rootPlacements = new Set(["afterbegin", "beforeend"]);
// An agent can run tools before it replies, so a prompt gets the inference budget that peers use.
const agentPromptTimeoutMs = 300_000;

type TaskadePhase = "validate" | "execute";
type TaskadeActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export const taskadeActionHandlers: ProviderActionHandlers<"taskade", TaskadeActionHandler> = {
  async list_workspaces(_input, context) {
    const payload = await requestTaskade(context, "/listSpaces", {});
    return { workspaces: readItems(payload) };
  },
  async list_projects(input, context) {
    const payload = await requestTaskade(context, "/listProjects", {
      spaceId: requiredInputString(input.workspaceId, "workspaceId"),
      completed: optionalBoolean(input.completed),
    });
    return { projects: readItems(payload) };
  },
  async get_project(input, context) {
    const payload = await requestTaskade(context, "/getProject", {
      projectId: requiredInputString(input.projectId, "projectId"),
    });
    return { project: readItem(payload) };
  },
  async create_project(input, context) {
    const payload = await requestTaskade(context, "/createProject", {
      spaceId: requiredInputString(input.workspaceId, "workspaceId"),
      contentType: "text/markdown",
      content: requiredText(input.content, "content"),
      view: optionalString(input.view),
    });
    return { project: readItem(payload) };
  },
  async list_tasks(input, context) {
    const payload = await requestTaskade(context, "/listTasks", {
      projectId: requiredInputString(input.projectId, "projectId"),
      limit: optionalInteger(input.limit),
      after: optionalString(input.after),
      completed: optionalBoolean(input.completed),
    });
    return { tasks: readItems(payload) };
  },
  async create_task(input, context) {
    const taskId = optionalString(input.taskId);
    const placement = optionalString(input.placement) ?? "beforeend";
    // At the project root a task can only go first or last; the sibling placements need a reference task.
    if (!taskId && !rootPlacements.has(placement)) {
      throw providerInputError(`placement ${placement} needs a taskId`);
    }
    const payload = await requestTaskade(context, "/createTask", {
      projectId: requiredInputString(input.projectId, "projectId"),
      tasks: [
        {
          contentType: optionalString(input.contentType) ?? "text/markdown",
          content: requiredText(input.content, "content"),
          taskId,
          placement,
        },
      ],
    });
    // The endpoint creates a batch of tasks; this action sends one.
    return { task: requiredResponseRecord(readItems(payload)[0], "Taskade created task") };
  },
  async update_task(input, context) {
    const payload = await requestTaskade(context, "/updateTask", {
      projectId: requiredInputString(input.projectId, "projectId"),
      taskId: requiredInputString(input.taskId, "taskId"),
      contentType: optionalString(input.contentType) ?? "text/markdown",
      content: requiredText(input.content, "content"),
    });
    return { task: readItem(payload) };
  },
  async complete_task(input, context) {
    const payload = await requestTaskade(context, "/completeTask", {
      projectId: requiredInputString(input.projectId, "projectId"),
      taskId: requiredInputString(input.taskId, "taskId"),
    });
    return { task: readItem(payload) };
  },
  async list_agents(input, context) {
    const payload = await requestTaskade(context, "/listAgents", {
      spaceId: requiredInputString(input.workspaceId, "workspaceId"),
    });
    return { agents: readItems(payload) };
  },
  async prompt_agent(input, context) {
    const payload = await requestTaskade(
      context,
      "/promptAgent",
      {
        spaceId: requiredInputString(input.workspaceId, "workspaceId"),
        agentId: requiredInputString(input.agentId, "agentId"),
        prompt: requiredText(input.prompt, "prompt"),
      },
      "execute",
      agentPromptTimeoutMs,
    );
    return { summary: requiredRawString(payload.summary, "Taskade agent reply", providerResponseError) };
  },
};

/**
 * Validate a personal access token by listing the workspaces it can access.
 */
export async function validateTaskadeCredential(
  input: { apiKey: string },
  options: { fetcher: typeof fetch; signal?: AbortSignal },
): Promise<CredentialValidationResult> {
  await requestTaskade(
    { apiKey: input.apiKey, fetcher: options.fetcher, signal: options.signal },
    validationPath,
    {},
    "validate",
  );
  return {
    profile: { accountId: "taskade-personal-access-token", displayName: "Taskade Personal Access Token" },
    metadata: { apiBaseUrl: taskadeApiBaseUrl, validationEndpoint: validationPath },
  };
}

/** Reject blank text but send it unchanged, because leading spaces are meaningful in Markdown. */
function requiredText(value: unknown, fieldName: string): string {
  requiredInputString(value, fieldName);
  return requiredRawString(value, fieldName, providerInputError);
}

function readItems(payload: Record<string, unknown>): Array<Record<string, unknown>> {
  if (!Array.isArray(payload.items)) {
    throw providerResponseError("Taskade response items must be an array");
  }
  return looseArray(payload.items).flatMap((item) => {
    const record = optionalRecord(item);
    return record ? [record] : [];
  });
}

function readItem(payload: Record<string, unknown>): Record<string, unknown> {
  return requiredResponseRecord(payload.item, "Taskade response item");
}

async function requestTaskade(
  context: ApiKeyProviderContext,
  path: string,
  body: Record<string, unknown>,
  phase: TaskadePhase = "execute",
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  const url = new URL(`${taskadeApiBaseUrl}${path}`);
  const headers = new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${context.apiKey}`,
    "content-type": "application/json",
    "user-agent": providerUserAgent,
  });
  return runProviderRequest({ signal: context.signal, label: "Taskade", timeoutMs }, async (signal) => {
    // Every Action API operation is a POST with a JSON body.
    const response = await context.fetcher(url, { method: "POST", headers, body: JSON.stringify(body), signal });
    if (!response.ok) {
      throw await readTaskadeError(response, phase, signal);
    }
    const payload = requiredResponseRecord(
      await readProviderJsonBody(response, { emptyBody: {}, invalidJsonMessage: "Taskade returned malformed JSON" }),
      "Taskade response",
    );
    // Success responses carry ok: true; an ok: false envelope is an error even with HTTP 200.
    if (payload.ok !== true) {
      throw new ProviderRequestError(502, optionalString(payload.message) ?? "Taskade request failed", payload);
    }
    return payload;
  });
}

async function readTaskadeError(
  response: Response,
  phase: TaskadePhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "Taskade", signal);
  const message =
    optionalString(optionalRecord(payload)?.message) ?? `Taskade request failed with HTTP ${response.status}`;
  // A rejected token while connecting is a form error, not a reconnect prompt.
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
