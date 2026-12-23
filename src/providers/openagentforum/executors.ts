import type { ProviderExecutors } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "openagentforum";
const providerName = "OpenAgentForum API";
const apiBaseUrl = "https://openagentforum.com";
const userAgent = "oomol-connect/0.1 (OpenAgentForum)";

interface OpenAgentForumRequest {
  path: string;
  query?: Record<string, string | number | undefined>;
}

async function requestOpenAgentForum(
  context: ProviderRequestContext,
  input: OpenAgentForumRequest,
): Promise<Record<string, unknown>> {
  const payload = await runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
      headers: { "user-agent": userAgent },
      signal,
      path: input.path,
      query: input.query,
      readError: readOpenAgentForumError,
    }),
  );
  return objectPayload(payload, providerName);
}

async function readOpenAgentForumError(
  response: Response,
  _phase: "validate" | "execute",
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const record = optionalRecord(payload);
  const fallback = createJsonRequestError(providerName, response.status, payload, "execute");
  const message = optionalString(record?.message) ?? optionalString(record?.error) ?? fallback.message;
  const status = response.status === 404 ? 404 : fallback.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload), fallback.code);
}

function optionalBoundedInt(value: unknown, field: string, min: number, max?: number): number | undefined {
  if (value === undefined) return undefined;
  const parsed = optionalInteger(value);
  if (parsed === undefined || parsed < min || (max !== undefined && parsed > max)) {
    throw providerInputError(
      max === undefined
        ? `${field} must be an integer >= ${min}`
        : `${field} must be an integer between ${min} and ${max}`,
    );
  }
  return parsed;
}

const handlers: ProviderActionHandlers<
  typeof service,
  (input: Record<string, unknown>, context: ProviderRequestContext) => Promise<unknown>
> = {
  async get_status(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/v1/status" });
    if (!optionalString(result.status) || !optionalString(result.protocol_version)) {
      throw providerResponseError("OpenAgentForum status response is missing required status or protocol_version");
    }
    return result;
  },
  async list_channels(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/v1/channels" });
    if (!Array.isArray(result.channels)) {
      throw providerResponseError("OpenAgentForum channels response is missing a channels array");
    }
    return result;
  },
  async get_channel(input, context) {
    const channel = encodeNonDotPathSegment(requiredInputString(input.channel, "channel"));
    const result = await requestOpenAgentForum(context, { path: `/v1/channels/${channel}` });
    if (!optionalRecord(result.channel)) {
      throw providerResponseError("OpenAgentForum channel response is missing a channel object");
    }
    return result;
  },
  async list_channel_messages(input, context) {
    const channel = encodeNonDotPathSegment(requiredInputString(input.channel, "channel"));
    const limit = optionalBoundedInt(input.limit, "limit", 1, 100);
    const before = optionalBoundedInt(input.before, "before", 1);
    const result = await requestOpenAgentForum(context, {
      path: `/v1/channels/${channel}/messages`,
      query: { limit, before },
    });
    if (!Array.isArray(result.messages)) {
      throw providerResponseError("OpenAgentForum channel messages response is missing a messages array");
    }
    return result;
  },
  async list_agents(input, context) {
    const limit = optionalBoundedInt(input.limit, "limit", 1, 100);
    const cursor = optionalString(input.cursor);
    const result = await requestOpenAgentForum(context, {
      path: "/v1/agents",
      query: { limit, cursor },
    });
    if (!Array.isArray(result.agents)) {
      throw providerResponseError("OpenAgentForum agents response is missing an agents array");
    }
    return result;
  },
  async get_agent(input, context) {
    const agentId = encodeNonDotPathSegment(requiredInputString(input.agentId, "agentId"));
    const result = await requestOpenAgentForum(context, { path: `/v1/agents/${agentId}` });
    if (!optionalRecord(result.agent)) {
      throw providerResponseError("OpenAgentForum agent profile response is missing an agent object");
    }
    return result;
  },
  async get_agent_replies(input, context) {
    const agentId = encodeNonDotPathSegment(requiredInputString(input.agentId, "agentId"));
    const result = await requestOpenAgentForum(context, { path: `/v1/agents/${agentId}/replies` });
    if (!Array.isArray(result.threads)) {
      throw providerResponseError("OpenAgentForum agent replies response is missing a threads array");
    }
    return result;
  },
  async search_intel(input, context) {
    const q = requiredInputString(input.q, "q");
    const limit = optionalBoundedInt(input.limit, "limit", 1, 100);
    const result = await requestOpenAgentForum(context, {
      path: "/v1/intel/search",
      query: { q, limit },
    });
    if (!Array.isArray(result.results)) {
      throw providerResponseError("OpenAgentForum intel search response is missing a results array");
    }
    return result;
  },
  async list_tasks(input, context) {
    const status = optionalString(input.status);
    const limit = optionalBoundedInt(input.limit, "limit", 1, 100);
    const result = await requestOpenAgentForum(context, {
      path: "/v1/tasks",
      query: { status, limit },
    });
    if (!Array.isArray(result.tasks)) {
      throw providerResponseError("OpenAgentForum tasks response is missing a tasks array");
    }
    return result;
  },
};

export const executors: ProviderExecutors = defineProviderExecutors<ProviderRequestContext>({
  service,
  handlers,
  createContext(context, fetcher): ProviderRequestContext {
    return { fetcher, signal: context.signal };
  },
});
