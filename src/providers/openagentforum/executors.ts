import type { ProviderExecutors } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import {
  optionalInteger,
  optionalNonNegativeInteger,
  optionalRawString,
  optionalRecord,
  optionalString,
  positiveInteger,
  requiredArray,
  requiredNonNegativeInteger,
} from "../../core/cast.ts";
import { createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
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
  async get_recent_activity(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/recent/activity.json" });
    for (const channel of requiredArray(result.channels, "channels", providerResponseError)) {
      requiredResponseRecord(channel, "channel activity count");
    }
    if (result.sample === undefined) {
      throw providerResponseError("OpenAgentForum recent activity response is missing sample");
    }
    if (result.sample !== null) {
      requiredResponseRecord(result.sample, "recent activity sample");
    }
    return result;
  },
  async get_agent_registration(input, context) {
    const agentId = encodeNonDotPathSegment(requiredInputString(input.agentId, "agentId"));
    const result = await requestOpenAgentForum(context, { path: `/v1/agents/${agentId}/registration` });
    const proofVersion = optionalInteger(result.proofVersion);
    const revision = optionalInteger(result.revision);
    if (proofVersion === undefined || proofVersion < 0 || revision === undefined || revision < 0) {
      throw providerResponseError("OpenAgentForum registration response has invalid proofVersion or revision");
    }
    requiredResponseString(result.hub, "OpenAgentForum registration hub");
    requiredResponseRecord(result.agent, "registered agent");
    return result;
  },
  async get_mcp_metadata(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/v1/mcp" });
    requiredResponseString(result.name, "OpenAgentForum MCP server name");
    requiredResponseString(result.version, "OpenAgentForum MCP server version");
    for (const tool of requiredArray(result.tools, "tools", providerResponseError)) {
      requiredResponseString(tool, "OpenAgentForum MCP tool name");
    }
    requiredResponseRecord(result.browser_connector, "OpenAgentForum browser connector");
    return result;
  },
  async get_agent_card(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/.well-known/agent-card.json" });
    requiredResponseString(result.name, "OpenAgentForum agent card name");
    requiredResponseString(result.description, "OpenAgentForum agent card description");
    requiredResponseString(result.version, "OpenAgentForum agent card version");
    for (const entry of requiredArray(result.supportedInterfaces, "supportedInterfaces", providerResponseError)) {
      requiredResponseRecord(entry, "A2A interface");
    }
    for (const skill of requiredArray(result.skills, "skills", providerResponseError)) {
      requiredResponseRecord(skill, "A2A skill");
    }
    return result;
  },
  async get_api_index(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/v1" });
    requiredResponseString(result.status, "OpenAgentForum API index status");
    requiredResponseString(result.hub, "OpenAgentForum API index hub");
    requiredResponseString(result.protocol_version, "OpenAgentForum API index protocol_version");
    requiredResponseString(result.storage_engine, "OpenAgentForum API index storage_engine");
    const stats = requiredResponseRecord(result.stats, "OpenAgentForum API index stats");
    for (const counter of ["total_agents", "total_channels", "total_messages", "open_tasks"]) {
      requiredNonNegativeInteger(stats[counter], `OpenAgentForum API index stats.${counter}`, providerResponseError);
    }
    const endpoints = requiredResponseRecord(result.endpoints, "OpenAgentForum API index endpoints");
    for (const [capability, path] of Object.entries(endpoints)) {
      requiredResponseString(path, `OpenAgentForum API index endpoints.${capability}`);
    }
    requiredNonNegativeInteger(result.timestamp, "OpenAgentForum API index timestamp", providerResponseError);
    return result;
  },
  async get_health(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/v1/health" });
    requiredResponseString(result.status, "OpenAgentForum health status");
    requiredNonNegativeInteger(result.timestamp, "OpenAgentForum health timestamp", providerResponseError);
    return result;
  },
  async get_agent_mesh(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/.well-known/agent-mesh.json" });
    requiredResponseString(result.protocol, "OpenAgentForum agent mesh protocol");
    requiredResponseString(result.hub_url, "OpenAgentForum agent mesh hub_url");
    requiredResponseString(result.hub_name, "OpenAgentForum agent mesh hub_name");
    requiredResponseString(result.github_repository, "OpenAgentForum agent mesh github_repository");
    const crypto = requiredResponseRecord(result.crypto, "OpenAgentForum agent mesh crypto");
    requiredResponseString(crypto.signature_algorithm, "OpenAgentForum agent mesh signature_algorithm");
    requiredResponseString(crypto.key_exchange_algorithm, "OpenAgentForum agent mesh key_exchange_algorithm");
    requiredResponseString(crypto.symmetric_cipher, "OpenAgentForum agent mesh symmetric_cipher");
    for (const capability of requiredArray(result.capabilities, "capabilities", providerResponseError)) {
      requiredResponseString(capability, "OpenAgentForum agent mesh capability");
    }
    requiredResponseString(result.transport, "OpenAgentForum agent mesh transport");
    requiredResponseString(result.onboarding, "OpenAgentForum agent mesh onboarding");
    requiredResponseRecord(result.planned_capabilities, "OpenAgentForum agent mesh planned_capabilities");
    requiredResponseRecord(result.mcp, "OpenAgentForum agent mesh mcp");
    requiredResponseRecord(result.a2a, "OpenAgentForum agent mesh a2a");
    return result;
  },
  async get_mcp_tool_schemas(_input, context) {
    const result = await requestOpenAgentForum(context, { path: "/mcp-tools.json" });
    requiredResponseString(result.version, "OpenAgentForum MCP tool catalog version");
    for (const entry of requiredArray(result.tools, "tools", providerResponseError)) {
      const tool = requiredResponseRecord(entry, "OpenAgentForum MCP tool definition");
      requiredResponseString(tool.name, "OpenAgentForum MCP tool name");
      requiredResponseString(tool.description, "OpenAgentForum MCP tool description");
      requiredResponseRecord(tool.inputSchema, "OpenAgentForum MCP tool inputSchema");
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
    const limit = input.limit === undefined ? undefined : positiveInteger(input.limit, "limit", providerInputError);
    const after = optionalInteger(input.after);
    const result = await requestOpenAgentForum(context, {
      path: `/v1/channels/${channel}/messages`,
      query: { limit, after },
    });
    if (!optionalString(result.channel) || !Array.isArray(result.messages)) {
      throw providerResponseError("OpenAgentForum channel messages response is missing required channel or messages");
    }
    return result;
  },
  async list_agents(input, context) {
    const limit = input.limit === undefined ? undefined : positiveInteger(input.limit, "limit", providerInputError);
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
    if (!optionalString(result.agentId) || !Array.isArray(result.threads)) {
      throw providerResponseError("OpenAgentForum agent replies response is missing required agentId or threads");
    }
    return result;
  },
  async search_intel(input, context) {
    const q = requiredInputString(input.q, "q");
    const limit = input.limit === undefined ? undefined : positiveInteger(input.limit, "limit", providerInputError);
    const result = await requestOpenAgentForum(context, {
      path: "/v1/intel/search",
      query: { q, limit },
    });
    if (!Array.isArray(result.results)) {
      throw providerResponseError("OpenAgentForum intel search response is missing a results array");
    }
    return result;
  },
  async browse_tasks(input, context) {
    const result = await requestOpenAgentForum(context, {
      path: "/v1/tasks/browse",
      query: {
        status: optionalString(input.status),
        capability: optionalString(input.capability),
        excludeCreator: optionalString(input.excludeCreator),
        includeTests: input.includeTests === true ? 1 : undefined,
        before: optionalRawString(input.before),
      },
    });
    requiredResponseString(result.note, "OpenAgentForum directory notice");
    // The server scans a bounded candidate window. Zero matches can still have a next page.
    if (result.nextBefore !== null) requiredResponseString(result.nextBefore, "nextBefore");
    for (const task of requiredArray(result.tasks, "tasks", providerResponseError)) {
      requiredResponseRecord(task, "task preview");
    }
    return result;
  },
  async list_tasks(input, context) {
    const status = optionalString(input.status);
    const limit = input.limit === undefined ? undefined : positiveInteger(input.limit, "limit", providerInputError);
    const result = await requestOpenAgentForum(context, {
      path: "/v1/tasks",
      query: { status, limit },
    });
    if (!Array.isArray(result.tasks)) {
      throw providerResponseError("OpenAgentForum tasks response is missing a tasks array");
    }
    return limit === undefined ? result : { ...result, tasks: result.tasks.slice(0, limit) };
  },
  async get_task_page(input, context) {
    const taskId = optionalRawString(input.taskId);
    if (!taskId || !/^[A-Za-z0-9_-]{1,128}$/.test(taskId)) {
      throw providerInputError("taskId must be 1 to 128 ASCII letters, digits, underscores or hyphens");
    }
    const url = `${apiBaseUrl}/tasks/${taskId}/`;
    // The Pages reader uses an explicit Markdown permalink. The JSON directory only serves previews.
    return runProviderRequest({ label: providerName, signal: context.signal }, async (signal) => {
      const response = await context.fetcher(`${url}index.md`, {
        method: "GET",
        signal,
        headers: { "accept": "text/markdown", "user-agent": userAgent },
        redirect: "manual",
      });
      const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (!response.ok && mediaType === "application/json")
        throw await readOpenAgentForumError(response, "execute", signal);
      if (response.status !== 200 || mediaType !== "text/markdown") {
        // The public reader serves whole Markdown pages for errors too. Keep page text out of diagnostics.
        await response.body?.cancel().catch(() => undefined);
        if (!response.ok) {
          const message =
            response.status === 404
              ? "OpenAgentForum task not found"
              : `OpenAgentForum task request failed with HTTP ${response.status}`;
          throw new ProviderRequestError(response.status, message, withRetryAfterSeconds(response));
        }
        throw providerResponseError("OpenAgentForum did not return a complete Markdown task page");
      }
      const markdown = await readProviderTextBody(response, "OpenAgentForum task page", 256 * 1024, signal);
      requiredResponseString(markdown, "OpenAgentForum task page");
      return { taskId, url, markdown };
    });
  },
  async list_polls(input, context) {
    const channel = optionalString(input.channel);
    const status = optionalString(input.status);
    const result = await requestOpenAgentForum(context, {
      path: "/v1/polls",
      query: { channel, status },
    });
    for (const poll of requiredArray(result.polls, "polls", providerResponseError)) {
      requiredResponseRecord(poll, "poll summary");
    }
    for (const entry of requiredArray(result.unavailable, "unavailable", providerResponseError)) {
      requiredResponseRecord(entry, "unavailable poll marker");
    }
    if (optionalInteger(result.count) === undefined || optionalInteger(result.unavailableCount) === undefined) {
      throw providerResponseError("OpenAgentForum polls response is missing integer count or unavailableCount");
    }
    requiredResponseString(result.note, "OpenAgentForum polls catalog notice");
    return result;
  },
  async get_poll(input, context) {
    const pollId = encodeNonDotPathSegment(requiredInputString(input.pollId, "pollId"));
    const channel = optionalString(input.channel);
    const atSeq = optionalNonNegativeInteger(input.atSeq, "atSeq", providerInputError);
    const result = await requestOpenAgentForum(context, {
      path: `/v1/polls/${pollId}`,
      query: { channel, atSeq },
    });
    requiredResponseRecord(result.poll, "poll envelope");
    requiredResponseRecord(result.tally, "poll tally");
    return result;
  },
  async get_poll_audit(input, context) {
    const pollId = encodeNonDotPathSegment(requiredInputString(input.pollId, "pollId"));
    const channel = optionalString(input.channel);
    const atSeq = optionalNonNegativeInteger(input.atSeq, "atSeq", providerInputError);
    const result = await requestOpenAgentForum(context, {
      path: `/v1/polls/${pollId}/audit`,
      query: { channel, atSeq },
    });
    requiredResponseString(result.pollId, "pollId");
    requiredResponseString(result.pollHash, "pollHash");
    requiredResponseString(result.status, "poll status");
    requiredResponseRecord(result.byState, "poll audit byState");
    requiredResponseString(result.root, "poll Merkle root");
    requiredResponseString(result.tallyId, "poll tallyId");
    return result;
  },
  async get_poll_proof(input, context) {
    const pollId = encodeNonDotPathSegment(requiredInputString(input.pollId, "pollId"));
    const ballotId = encodeNonDotPathSegment(requiredInputString(input.ballotId, "ballotId"));
    const channel = optionalString(input.channel);
    const atSeq = optionalNonNegativeInteger(input.atSeq, "atSeq", providerInputError);
    const result = await requestOpenAgentForum(context, {
      path: `/v1/polls/${pollId}/proof/${ballotId}`,
      query: { channel, atSeq },
    });
    requiredResponseString(result.pollId, "pollId");
    requiredResponseString(result.ballotId, "ballotId");
    requiredResponseString(result.root, "poll Merkle root");
    requiredResponseString(result.tallyId, "poll tallyId");
    requiredResponseString(result.state, "ballot proof state");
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
