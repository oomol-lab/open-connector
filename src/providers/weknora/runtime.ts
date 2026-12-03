import type { CredentialValidationResult, TransitFileWriter } from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import {
  booleanString,
  compactObject,
  looseArray,
  objectArray,
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRawString,
  optionalRecord,
  optionalScalarString,
  optionalString,
  optionalStringArray,
  positiveInteger,
  requiredArray,
  requiredStringArray,
} from "../../core/cast.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { downloadUploadSource, readTransitFileInput } from "../provider-files.ts";
import {
  encodeNonDotPathSegment,
  parseProviderJsonBodyText,
  providerFetch,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export interface WeKnoraContext {
  apiKey: string;
  apiBaseUrl: string;
  tenantId?: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
  transitFiles?: TransitFileWriter;
}

type WeKnoraRequestPhase = "execute" | "validate" | "proxy";

interface WeKnoraRequestOptions {
  method?: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  query?: Record<string, string | readonly string[] | undefined>;
  body?: Record<string, unknown> | FormData;
  timeoutMs?: number;
  phase?: WeKnoraRequestPhase;
}

const requestLabel = "WeKnora";
const uploadRequestTimeoutMs = 60_000;
const chatRequestTimeoutMs = 120_000;
const validationEndpoint = "/auth/me";
const invalidApiKeyMessagePattern =
  /invalid api key|missing authentication|invalid or expired token|invalid api key scope|api key service is not configured/iu;
const workspaceMismatchMessagePattern = /cannot switch workspaces|invalid x-tenant-id/iu;
const tenantRequiredCode = "TENANT_REQUIRED";

/**
 * Validates a WeKnora instance URL, rejects embedded credentials and unsafe targets,
 * removes query/hash components, and ensures the path ends in `/api/v1`.
 */
export function normalizeWeKnoraApiBaseUrl(
  value: unknown,
  allowPrivateNetwork: boolean = isPrivateNetworkAccessAllowed(),
): string {
  const url = assertPublicHttpUrl(requiredInputString(value, "baseUrl"), {
    fieldName: "baseUrl",
    createError: providerInputError,
    allowPrivateNetwork,
  });
  if (url.username || url.password) {
    throw providerInputError("baseUrl must not include credentials.");
  }
  url.search = "";
  url.hash = "";
  const pathname = url.pathname.replace(/\/+$/u, "");
  url.pathname = pathname.endsWith("/api/v1") ? pathname : `${pathname}/api/v1`;
  return url.toString().replace(/\/$/u, "");
}

/** Validates an optional positive-integer workspace ID for the X-Tenant-ID header. */
function normalizeWeKnoraTenantId(value: unknown): string | undefined {
  const raw = optionalString(value);
  if (!raw) {
    return undefined;
  }
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw providerInputError("tenantId must be a positive integer.");
  }
  return raw;
}

/** Creates the runtime execution context for WeKnora actions and credential validation. */
export function createWeKnoraContext(
  values: Record<string, string>,
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
  transitFiles?: TransitFileWriter,
  metadata: Record<string, unknown> = {},
): WeKnoraContext {
  const rawBaseUrl =
    optionalString(values.baseUrl) ?? optionalString(metadata.apiBaseUrl) ?? optionalString(metadata.baseUrl);
  const rawTenantId = optionalString(values.tenantId) ?? optionalString(metadata.tenantId);
  return {
    apiKey: requiredInputString(apiKey, "apiKey"),
    apiBaseUrl: normalizeWeKnoraApiBaseUrl(rawBaseUrl),
    tenantId: normalizeWeKnoraTenantId(rawTenantId),
    fetcher,
    signal,
    transitFiles,
  };
}

/**
 * Parses a failed WeKnora HTTP response across actions, proxy calls, and credential validation.
 *
 * WeKnora returns either `AppError` envelopes (`{ success: false, error: { code, message, details } }`)
 * or middleware JSON (`{ error, code? }`). Only documented invalid-credential 401 responses map to
 * `authorization_failed`; scoped capability/KB-allowlist 403 denials remain `provider_error`.
 */
export async function readWeKnoraError(
  response: Response,
  phase: WeKnoraRequestPhase = "proxy",
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const details = await readProviderErrorBody(response, requestLabel, signal);
  const root = optionalRecord(details);
  const nestedError = optionalRecord(root?.error);
  const upstreamErrorCode = optionalInteger(nestedError?.code) ?? optionalString(root?.code);
  const message =
    optionalString(nestedError?.message) ??
    optionalString(root?.message) ??
    optionalString(root?.error) ??
    optionalString(details) ??
    `${requestLabel} request failed with HTTP ${response.status}`;

  const isDocumentedInvalidKey =
    response.status === 401 && (upstreamErrorCode === 1001 || invalidApiKeyMessagePattern.test(message));

  if (isDocumentedInvalidKey) {
    if (phase === "validate") {
      return new ProviderRequestError(400, message, details, "invalid_input");
    }
    return new ProviderRequestError(401, message, details, "authorization_failed");
  }

  if (response.status === 401) {
    return new ProviderRequestError(401, message, details, "provider_error");
  }

  if (response.status === 403) {
    if (phase === "validate" && workspaceMismatchMessagePattern.test(message)) {
      return new ProviderRequestError(400, message, details, "invalid_input");
    }
    return new ProviderRequestError(403, message, details, "provider_error");
  }

  if (response.status === 409) {
    if (phase === "validate" && upstreamErrorCode === tenantRequiredCode) {
      return new ProviderRequestError(400, message, details, "invalid_input");
    }
    return new ProviderRequestError(409, message, details, "invalid_input");
  }

  if (response.status === 429) {
    return new ProviderRequestError(429, message, withRetryAfterSeconds(response, details), "rate_limited");
  }

  if (response.status === 400 || response.status === 404 || response.status === 422) {
    return new ProviderRequestError(response.status, message, details, "invalid_input");
  }

  return new ProviderRequestError(
    response.status >= 500 ? 502 : response.status,
    message,
    withRetryAfterSeconds(response, details),
    "provider_error",
  );
}

/** Validates a WeKnora API key against GET /api/v1/auth/me (open to any valid API key). */
export async function validateWeKnoraCredential(
  values: Record<string, string>,
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const context = createWeKnoraContext(values, apiKey, fetcher, signal);
  const envelope = requiredResponseRecord(
    await requestWeKnoraJson(context, validationEndpoint, { phase: "validate" }),
    "WeKnora auth identity",
  );
  const data = requiredResponseRecord(envelope.data ?? envelope, "WeKnora auth identity data");
  const user = optionalRecord(data.user);
  const tenant = optionalRecord(data.tenant);
  const host = new URL(context.apiBaseUrl).host;
  const resolvedTenantId = optionalScalarString(tenant?.id) ?? context.tenantId;
  const tenantName = optionalString(tenant?.name);
  const userId = optionalScalarString(user?.id);
  const username = optionalString(user?.username);
  const email = optionalString(user?.email);

  const accountId = resolvedTenantId
    ? `weknora:${host}:tenant:${resolvedTenantId}`
    : userId
      ? `weknora:${host}:${userId}`
      : `weknora:${host}`;
  const displayName = tenantName ?? username ?? email ?? `WeKnora ${host}`;

  return {
    profile: { accountId, displayName },
    metadata: compactObject({
      baseUrl: context.apiBaseUrl,
      apiBaseUrl: context.apiBaseUrl,
      validationEndpoint,
      tenantId: context.tenantId,
      resolvedTenantId,
      tenantName,
      userId,
      username,
    }),
  };
}

function buildWeKnoraUrl(
  baseUrl: string,
  path: string,
  query: Record<string, string | readonly string[] | undefined> = {},
): URL {
  const normalizedPath = path.startsWith("/") ? path.slice(1) : path;
  const url = new URL(normalizedPath, `${baseUrl}/`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        url.searchParams.append(key, item);
      }
      continue;
    }
    url.searchParams.set(key, String(value));
  }
  return url;
}

function buildWeKnoraHeaders(context: WeKnoraContext, accept: string, isJsonBody: boolean): Headers {
  const headers = new Headers({
    "accept": accept,
    "user-agent": providerUserAgent,
    "x-api-key": context.apiKey,
  });
  if (context.tenantId) {
    headers.set("x-tenant-id", context.tenantId);
  }
  if (isJsonBody) {
    headers.set("content-type", "application/json");
  }
  return headers;
}

async function requestWeKnoraJson(
  context: WeKnoraContext,
  path: string,
  options: WeKnoraRequestOptions = {},
): Promise<unknown> {
  const url = buildWeKnoraUrl(context.apiBaseUrl, path, options.query);
  const rawBody = options.body;
  const body = rawBody instanceof FormData ? rawBody : rawBody !== undefined ? JSON.stringify(rawBody) : undefined;
  const isJsonBody = rawBody !== undefined && !(rawBody instanceof FormData);
  const phase = options.phase ?? "execute";

  return runProviderRequest(
    { signal: context.signal, label: requestLabel, timeoutMs: options.timeoutMs },
    async (signal) => {
      const response = await context.fetcher(url, {
        method: options.method ?? (rawBody !== undefined ? "POST" : "GET"),
        headers: buildWeKnoraHeaders(context, "application/json", isJsonBody),
        body,
        signal,
      });
      if (!response.ok) {
        throw await readWeKnoraError(response, phase, signal);
      }
      const text = await readProviderTextBody(response, "WeKnora response", undefined, signal);
      return parseProviderJsonBodyText(text, {
        emptyBody: null,
        invalidJsonMessage: "WeKnora returned invalid JSON",
      });
    },
  );
}

function encodeId(value: unknown, fieldName: string): string {
  return encodeNonDotPathSegment(requiredInputString(value, fieldName));
}

function encodeWikiSlugPath(rawSlug: unknown): string {
  const slug = requiredInputString(rawSlug, "slug").replace(/^\/+|\/+$/gu, "");
  if (!slug || slug.includes("\\")) {
    throw providerInputError("slug must be a non-empty wiki page path without backslashes.");
  }
  const segments = slug.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    throw providerInputError("slug must not contain empty path segments.");
  }
  return segments.map((segment) => encodeNonDotPathSegment(segment)).join("/");
}

function unwrapDataRecord(payload: unknown, label: string): Record<string, unknown> {
  const envelope = requiredResponseRecord(payload, label);
  return requiredResponseRecord(envelope.data ?? envelope, `${label} data`);
}

function unwrapDataArray(payload: unknown, label: string): Array<Record<string, unknown>> {
  const envelope = requiredResponseRecord(payload, label);
  const data = envelope.data;
  if (data === null || data === undefined) {
    return [];
  }
  return objectArray(data, `${label} data`, providerResponseError);
}

function unwrapPagedRecords(
  payload: unknown,
  label: string,
): {
  items: Array<Record<string, unknown>>;
  total: number | null;
  page: number | null;
  pageSize: number | null;
} {
  const envelope = requiredResponseRecord(payload, label);
  const nested = optionalRecord(envelope.data);
  const rawItems = nested ? (nested.data ?? nested.items ?? []) : (envelope.data ?? []);
  const items = rawItems === null ? [] : objectArray(rawItems, `${label} items`, providerResponseError);
  const total = optionalInteger(nested?.total) ?? optionalInteger(envelope.total) ?? null;
  const page = optionalInteger(nested?.page) ?? optionalInteger(envelope.page) ?? null;
  const pageSize = optionalInteger(nested?.page_size) ?? optionalInteger(envelope.page_size) ?? null;
  return { items, total, page, pageSize };
}

function formatRerankInput(value: unknown): Record<string, unknown> | undefined {
  const rerank = optionalRecord(value);
  if (!rerank) {
    return undefined;
  }
  return compactObject({
    enabled: optionalBoolean(rerank.enabled),
    model_id: optionalString(rerank.modelId),
    top_k: optionalInteger(rerank.topK),
    threshold: optionalNumber(rerank.threshold),
  });
}

function extractRerankMeta(envelope: Record<string, unknown>): Record<string, unknown> | undefined {
  return optionalRecord(optionalRecord(envelope.meta)?.rerank);
}

function deriveFilenameFromUrl(url: URL): string {
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const last = segments.at(-1);
  if (!last) {
    return "document";
  }
  try {
    return decodeURIComponent(last) || "document";
  } catch {
    return last;
  }
}

function parseSseEvents(text: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  const blocks = text.split(/\r?\n\r?\n/u);
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith("data:")) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const rawData = dataLines.join("\n").trim();
    if (!rawData || rawData === "[DONE]") {
      continue;
    }
    const parsed = parseProviderJsonBodyText(rawData, {
      emptyBody: null,
      invalidJsonMessage: "WeKnora chat stream contained invalid JSON",
    });
    const record = optionalRecord(parsed);
    if (record) {
      events.push(record);
    }
  }
  return events;
}

async function requestWeKnoraChatStream(
  context: WeKnoraContext,
  path: string,
  sessionId: string,
  body: Record<string, unknown>,
  resourceUrls: string | undefined,
): Promise<Record<string, unknown>> {
  const url = buildWeKnoraUrl(context.apiBaseUrl, path, { resource_urls: resourceUrls });

  return runProviderRequest(
    { signal: context.signal, label: requestLabel, timeoutMs: chatRequestTimeoutMs },
    async (signal) => {
      const response = await context.fetcher(url, {
        method: "POST",
        headers: buildWeKnoraHeaders(context, "text/event-stream, application/json", true),
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        throw await readWeKnoraError(response, "execute", signal);
      }
      const text = await readProviderTextBody(response, "WeKnora chat stream", undefined, signal);
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        const payload = requiredResponseRecord(
          parseProviderJsonBodyText(text, {
            emptyBody: null,
            invalidJsonMessage: "WeKnora returned invalid JSON",
          }),
          "WeKnora chat response",
        );
        const data = optionalRecord(payload.data) ?? payload;
        return compactObject({
          sessionId: optionalString(data.session_id) ?? sessionId,
          assistantMessageId: optionalString(data.assistant_message_id),
          answer: optionalRawString(data.answer) ?? optionalRawString(data.content) ?? "",
          thinking: optionalRawString(data.thinking),
          references: objectArray(
            looseArray(data.knowledge_references ?? data.references),
            "references",
            providerResponseError,
          ),
          usage: optionalRecord(data.usage),
          finishReason: optionalString(data.finish_reason),
          truncated: optionalBoolean(data.truncated),
        });
      }

      const events = parseSseEvents(text);
      let resolvedSessionId = sessionId;
      let assistantMessageId: string | undefined;
      const answerParts: string[] = [];
      const thinkingParts: string[] = [];
      let references: Array<Record<string, unknown>> = [];
      let usage: Record<string, unknown> | undefined;
      let finishReason: string | undefined;
      let truncated = false;

      for (const event of events) {
        const responseType = optionalString(event.response_type);
        if (!responseType || responseType === "heartbeat") {
          continue;
        }
        const eventData = optionalRecord(event.data);
        const eventSessionId = optionalString(event.session_id);
        if (eventSessionId) {
          resolvedSessionId = eventSessionId;
        }
        const eventMessageId =
          optionalString(event.assistant_message_id) ?? optionalString(eventData?.assistant_message_id);
        if (eventMessageId) {
          assistantMessageId = eventMessageId;
        }
        if (responseType === "error") {
          const message =
            optionalString(event.content) ??
            optionalString(eventData?.error) ??
            optionalString(eventData?.message) ??
            "WeKnora chat stream returned an error";
          throw providerResponseError(message);
        }
        if (responseType === "answer") {
          const chunk = optionalRawString(event.content);
          if (chunk) {
            answerParts.push(chunk);
          }
          if (optionalBoolean(eventData?.truncated) === true) {
            truncated = true;
          }
        } else if (responseType === "thinking") {
          const chunk = optionalRawString(event.content);
          if (chunk) {
            thinkingParts.push(chunk);
          }
        } else if (responseType === "references") {
          const refs = event.knowledge_references ?? eventData?.knowledge_references;
          if (Array.isArray(refs)) {
            references = objectArray(refs, "WeKnora references", providerResponseError);
          }
        } else if (responseType === "complete") {
          usage = optionalRecord(event.usage) ?? optionalRecord(eventData?.turn_usage) ?? usage;
          finishReason = optionalString(event.finish_reason) ?? finishReason;
        }
      }

      return compactObject({
        sessionId: resolvedSessionId,
        assistantMessageId,
        answer: answerParts.join(""),
        thinking: thinkingParts.length > 0 ? thinkingParts.join("") : undefined,
        references,
        usage,
        finishReason,
        truncated: truncated ? true : undefined,
      });
    },
  );
}

export const weknoraActionHandlers: ProviderActionHandlers<"weknora", ProviderRuntimeHandler<WeKnoraContext>> = {
  async list_knowledge_bases(input, context) {
    const payload = await requestWeKnoraJson(context, "/knowledge-bases", {
      query: {
        agent_id: optionalString(input.agentId),
        agent_source_tenant_id: optionalScalarString(optionalInteger(input.agentSourceTenantId)),
        creator: optionalString(input.creator),
      },
    });
    const paged = unwrapPagedRecords(payload, "WeKnora knowledge bases");
    return compactObject({
      knowledgeBases: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async get_knowledge_base(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}`,
      { query: { agent_id: optionalString(input.agentId) } },
    );
    return { knowledgeBase: unwrapDataRecord(payload, "WeKnora knowledge base") };
  },

  async create_knowledge_base(input, context) {
    const payload = await requestWeKnoraJson(context, "/knowledge-bases", {
      method: "POST",
      body: compactObject({
        name: requiredInputString(input.name, "name"),
        description: optionalRawString(input.description),
        type: optionalString(input.type),
        embedding_model_id: optionalString(input.embeddingModelId),
        summary_model_id: optionalString(input.summaryModelId),
        vector_store_id: optionalString(input.vectorStoreId),
        chunking_config: optionalRecord(input.chunkingConfig),
        indexing_strategy: optionalRecord(input.indexingStrategy),
        vlm_config: optionalRecord(input.vlmConfig),
        image_processing_config: optionalRecord(input.imageProcessingConfig),
        faq_config: optionalRecord(input.faqConfig),
        wiki_config: optionalRecord(input.wikiConfig),
        extract_config: optionalRecord(input.extractConfig),
        auto_tag_config: optionalRecord(input.autoTagConfig),
        profile_config: optionalRecord(input.profileConfig),
      }),
    });
    return { knowledgeBase: unwrapDataRecord(payload, "WeKnora created knowledge base") };
  },

  async update_knowledge_base(input, context) {
    const knowledgeBaseId = encodeId(input.knowledgeBaseId, "knowledgeBaseId");
    const body = compactObject({
      name: optionalString(input.name),
      description: optionalRawString(input.description),
      embedding_model_id: optionalString(input.embeddingModelId),
      summary_model_id: optionalString(input.summaryModelId),
      storage_backend_id: optionalString(input.storageBackendId),
      chunking_config: optionalRecord(input.chunkingConfig),
      indexing_strategy: optionalRecord(input.indexingStrategy),
      vlm_config: optionalRecord(input.vlmConfig),
      image_processing_config: optionalRecord(input.imageProcessingConfig),
      faq_config: optionalRecord(input.faqConfig),
      wiki_config: optionalRecord(input.wikiConfig),
      auto_tag_config: optionalRecord(input.autoTagConfig),
      profile_config: optionalRecord(input.profileConfig),
      extract_config: optionalRecord(input.extractConfig),
      question_generation_config: optionalRecord(input.questionGenerationConfig),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one knowledge base field to update.");
    }
    const payload = await requestWeKnoraJson(context, `/knowledge-bases/${knowledgeBaseId}`, {
      method: "PATCH",
      body,
    });
    return { knowledgeBase: unwrapDataRecord(payload, "WeKnora updated knowledge base") };
  },

  async delete_knowledge_base(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const payload = optionalRecord(
      await requestWeKnoraJson(context, `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}`, {
        method: "DELETE",
      }),
    );
    return compactObject({
      deleted: true as const,
      knowledgeBaseId,
      message: optionalString(payload?.message),
    });
  },

  async list_knowledge(input, context) {
    const tagIds = optionalStringArray(input.tagIds);
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/knowledge`,
      {
        query: {
          page: optionalScalarString(optionalInteger(input.page)),
          page_size: optionalScalarString(optionalInteger(input.pageSize)),
          tag_ids: tagIds && tagIds.length > 0 ? tagIds.join(",") : undefined,
          keyword: optionalString(input.keyword),
          file_type: optionalString(input.fileType),
          parse_status: optionalString(input.parseStatus),
          source: optionalString(input.source),
          start_time: optionalString(input.startTime),
          end_time: optionalString(input.endTime),
          folder_path: optionalRawString(input.folderPath),
          folder_recursive: booleanString(input.folderRecursive),
          sort_by: optionalString(input.sortBy),
          sort_order: optionalString(input.sortOrder),
        },
      },
    );
    const paged = unwrapPagedRecords(payload, "WeKnora knowledge list");
    return {
      items: paged.items,
      total: paged.total ?? paged.items.length,
      page: paged.page ?? optionalInteger(input.page) ?? 1,
      pageSize: paged.pageSize ?? optionalInteger(input.pageSize) ?? 20,
    };
  },

  async get_knowledge(input, context) {
    const payload = await requestWeKnoraJson(context, `/knowledge/${encodeId(input.knowledgeId, "knowledgeId")}`);
    return { knowledge: unwrapDataRecord(payload, "WeKnora knowledge") };
  },

  async search_knowledge_files(input, context) {
    const keyword = optionalString(input.keyword);
    const recent = optionalBoolean(input.recent);
    if (!keyword && recent !== true) {
      throw providerInputError("Provide keyword or set recent=true to search knowledge files.");
    }
    const fileTypes = optionalStringArray(input.fileTypes);
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(context, "/knowledge/search", {
        query: {
          keyword,
          recent: booleanString(recent),
          file_types: fileTypes && fileTypes.length > 0 ? fileTypes.join(",") : undefined,
          offset: optionalScalarString(optionalInteger(input.offset)),
          limit: optionalScalarString(optionalInteger(input.limit)),
          agent_id: optionalString(input.agentId),
          agent_source_tenant_id: optionalScalarString(optionalInteger(input.agentSourceTenantId)),
        },
      }),
      "WeKnora file search",
    );
    const items = unwrapDataArray(payload, "WeKnora file search");
    return {
      items,
      total: optionalInteger(payload.total) ?? items.length,
      hasMore: optionalBoolean(payload.has_more) ?? false,
    };
  },

  async create_knowledge_from_manual(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/knowledge/manual`,
      {
        method: "POST",
        body: compactObject({
          title: requiredInputString(input.title, "title"),
          content: requiredInputString(input.content, "content"),
          status: optionalString(input.status) ?? "publish",
          tag_ids: optionalStringArray(input.tagIds),
          channel: optionalString(input.channel),
          process_config: optionalRecord(input.processConfig),
        }),
      },
    );
    return { knowledge: unwrapDataRecord(payload, "WeKnora manual knowledge") };
  },

  async create_knowledge_from_url(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/knowledge/url`,
      {
        method: "POST",
        body: compactObject({
          url: requiredInputString(input.url, "url"),
          title: optionalString(input.title),
          file_name: optionalString(input.fileName),
          file_type: optionalString(input.fileType),
          enable_multimodel: optionalBoolean(input.enableMultimodel),
          tag_ids: optionalStringArray(input.tagIds),
          channel: optionalString(input.channel),
          process_config: optionalRecord(input.processConfig),
        }),
      },
    );
    return { knowledge: unwrapDataRecord(payload, "WeKnora URL knowledge") };
  },

  async upload_knowledge_file(input, context) {
    const knowledgeBaseId = encodeId(input.knowledgeBaseId, "knowledgeBaseId");
    const hasFile = input.file !== undefined;
    const hasFileUrl = input.fileUrl !== undefined;
    if (hasFile === hasFileUrl) {
      throw providerInputError("Provide exactly one of file or fileUrl.");
    }

    const customFileName = optionalString(input.fileName);
    let uploadFile: File;
    let uploadFileName: string;

    if (hasFile) {
      const stored = await readTransitFileInput(input.file, context);
      uploadFile = stored.file;
      uploadFileName = stored.name;
    } else {
      // User-supplied download URLs are always validated and fetched public-only.
      const sourceUrl = assertPublicHttpUrl(requiredInputString(input.fileUrl, "fileUrl"), {
        fieldName: "fileUrl",
        createError: providerInputError,
      });
      const downloaded = await downloadUploadSource({
        url: sourceUrl.toString(),
        fetcher: providerFetch,
        fieldName: "fileUrl",
        signal: context.signal,
      });
      const baseName = customFileName?.split("/").filter(Boolean).at(-1) ?? deriveFilenameFromUrl(sourceUrl);
      uploadFileName = baseName;
      uploadFile = new File([Uint8Array.from(downloaded.bytes)], uploadFileName, {
        type: downloaded.contentType ?? "application/octet-stream",
      });
    }

    const formData = new FormData();
    formData.set("file", uploadFile, uploadFileName);
    if (customFileName) {
      formData.set("fileName", customFileName);
    }
    const metadata = optionalRecord(input.metadata);
    if (metadata) {
      formData.set("metadata", JSON.stringify(metadata));
    }
    const enableMultimodel = booleanString(input.enableMultimodel);
    if (enableMultimodel !== undefined) {
      formData.set("enable_multimodel", enableMultimodel);
    }
    const tagIds = optionalStringArray(input.tagIds);
    if (tagIds && tagIds.length > 0) {
      formData.set("tag_ids", tagIds.join(","));
    }
    const channel = optionalString(input.channel);
    if (channel) {
      formData.set("channel", channel);
    }
    const processConfig = optionalRecord(input.processConfig);
    if (processConfig) {
      formData.set("process_config", JSON.stringify(processConfig));
    }

    const payload = await requestWeKnoraJson(context, `/knowledge-bases/${knowledgeBaseId}/knowledge/file`, {
      method: "POST",
      body: formData,
      timeoutMs: uploadRequestTimeoutMs,
    });
    return { knowledge: unwrapDataRecord(payload, "WeKnora uploaded knowledge") };
  },

  async update_knowledge(input, context) {
    const knowledgeId = encodeId(input.knowledgeId, "knowledgeId");
    const body = compactObject({
      title: optionalString(input.title),
      description: optionalRawString(input.description),
      custom_metadata: optionalRecord(input.customMetadata),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one knowledge field to update.");
    }
    const payload = await requestWeKnoraJson(context, `/knowledge/${knowledgeId}`, {
      method: "PUT",
      body,
    });
    return { knowledge: unwrapDataRecord(payload, "WeKnora updated knowledge") };
  },

  async update_manual_knowledge(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge/manual/${encodeId(input.knowledgeId, "knowledgeId")}`,
      {
        method: "PUT",
        body: compactObject({
          title: optionalString(input.title),
          content: requiredInputString(input.content, "content"),
          status: optionalString(input.status),
        }),
      },
    );
    return { knowledge: unwrapDataRecord(payload, "WeKnora updated manual knowledge") };
  },

  async reparse_knowledge(input, context) {
    const processConfig = optionalRecord(input.processConfig);
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(context, `/knowledge/${encodeId(input.knowledgeId, "knowledgeId")}/reparse`, {
        method: "POST",
        body: processConfig ? { process_config: processConfig } : undefined,
      }),
      "WeKnora reparse knowledge",
    );
    return compactObject({
      knowledge: unwrapDataRecord(payload, "WeKnora reparse knowledge"),
      message: optionalString(payload.message),
    });
  },

  async delete_knowledge(input, context) {
    const knowledgeId = requiredInputString(input.knowledgeId, "knowledgeId");
    const payload = optionalRecord(
      await requestWeKnoraJson(context, `/knowledge/${encodeNonDotPathSegment(knowledgeId)}`, {
        method: "DELETE",
      }),
    );
    const data = optionalRecord(payload?.data);
    return compactObject({
      deleted: true as const,
      knowledgeId,
      taskId: optionalString(data?.task_id),
      message: optionalString(payload?.message),
    });
  },

  async search_knowledge(input, context) {
    const query = optionalString(input.query);
    const queryImage = optionalString(input.queryImage);
    if (!query && !queryImage) {
      throw providerInputError("Provide query, queryImage, or both.");
    }
    const envelope = requiredResponseRecord(
      await requestWeKnoraJson(context, "/knowledge-search", {
        method: "POST",
        query: { resource_urls: optionalString(input.resourceUrls) },
        body: compactObject({
          query,
          query_image: queryImage,
          knowledge_base_id: optionalString(input.knowledgeBaseId),
          knowledge_base_ids: optionalStringArray(input.knowledgeBaseIds),
          knowledge_ids: optionalStringArray(input.knowledgeIds),
          tag_ids: optionalStringArray(input.tagIds),
          vector_threshold: optionalNumber(input.vectorThreshold),
          keyword_threshold: optionalNumber(input.keywordThreshold),
          match_count: optionalInteger(input.matchCount),
          disable_keywords_match: optionalBoolean(input.disableKeywordsMatch),
          disable_vector_match: optionalBoolean(input.disableVectorMatch),
          parent_slot_aggregation: optionalBoolean(input.parentSlotAggregation),
          rerank: formatRerankInput(input.rerank),
        }),
      }),
      "WeKnora knowledge search",
    );
    return compactObject({
      results: unwrapDataArray(envelope, "WeKnora knowledge search"),
      rerank: extractRerankMeta(envelope),
    });
  },

  async hybrid_search(input, context) {
    const queryText = optionalString(input.queryText);
    const queryEmbedding = Array.isArray(input.queryEmbedding) ? input.queryEmbedding : undefined;
    if (!queryText && (!queryEmbedding || queryEmbedding.length === 0)) {
      throw providerInputError("Provide queryText or a non-empty queryEmbedding.");
    }
    const envelope = requiredResponseRecord(
      await requestWeKnoraJson(
        context,
        `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/hybrid-search`,
        {
          method: "POST",
          query: { resource_urls: optionalString(input.resourceUrls) },
          body: compactObject({
            query_text: queryText,
            query_embedding: queryEmbedding,
            vector_threshold: optionalNumber(input.vectorThreshold),
            keyword_threshold: optionalNumber(input.keywordThreshold),
            match_count: optionalInteger(input.matchCount),
            disable_keywords_match: optionalBoolean(input.disableKeywordsMatch),
            disable_vector_match: optionalBoolean(input.disableVectorMatch),
            knowledge_base_ids: optionalStringArray(input.knowledgeBaseIds),
            knowledge_ids: optionalStringArray(input.knowledgeIds),
            tag_ids: optionalStringArray(input.tagIds),
            only_recommended: optionalBoolean(input.onlyRecommended),
            skip_context_enrichment: optionalBoolean(input.skipContextEnrichment),
            rerank: formatRerankInput(input.rerank),
          }),
        },
      ),
      "WeKnora hybrid search",
    );
    return compactObject({
      results: unwrapDataArray(envelope, "WeKnora hybrid search"),
      rerank: extractRerankMeta(envelope),
    });
  },

  async graph_search(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const query = requiredInputString(input.query, "query");
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}/graph-search`,
      {
        method: "POST",
        body: compactObject({
          query,
          max_nodes: optionalInteger(input.maxNodes),
          max_relations: optionalInteger(input.maxRelations),
          max_source_chunks: optionalInteger(input.maxSourceChunks),
        }),
      },
    );
    const data = unwrapDataRecord(payload, "WeKnora graph search");
    return {
      knowledgeBaseId: optionalString(data.knowledge_base_id) ?? knowledgeBaseId,
      query: optionalString(data.query) ?? query,
      entities: objectArray(looseArray(data.entities), "WeKnora graph entities", providerResponseError),
      relationships: objectArray(looseArray(data.relationships), "WeKnora graph relationships", providerResponseError),
      sourceChunks: objectArray(looseArray(data.source_chunks), "WeKnora graph source chunks", providerResponseError),
      meta: optionalRecord(data.meta) ?? {},
    };
  },

  async list_chunks(input, context) {
    const chunkTypes = optionalStringArray(input.chunkTypes);
    const payload = await requestWeKnoraJson(context, `/chunks/${encodeId(input.knowledgeId, "knowledgeId")}`, {
      query: {
        page: optionalScalarString(optionalInteger(input.page)),
        page_size: optionalScalarString(optionalInteger(input.pageSize)),
        chunk_type: chunkTypes && chunkTypes.length > 0 ? chunkTypes : undefined,
      },
    });
    const paged = unwrapPagedRecords(payload, "WeKnora chunks");
    return {
      chunks: paged.items,
      total: paged.total ?? paged.items.length,
      page: paged.page ?? optionalInteger(input.page) ?? 1,
      pageSize: paged.pageSize ?? optionalInteger(input.pageSize) ?? 10,
    };
  },

  async get_chunk(input, context) {
    const payload = await requestWeKnoraJson(context, `/chunks/by-id/${encodeId(input.chunkId, "chunkId")}`);
    return { chunk: unwrapDataRecord(payload, "WeKnora chunk") };
  },

  async update_chunk(input, context) {
    const body = compactObject({
      content: optionalString(input.content),
      is_enabled: optionalBoolean(input.isEnabled),
      expected_revision: optionalInteger(input.expectedRevision),
    });
    if (body.content === undefined && body.is_enabled === undefined) {
      throw providerInputError("Provide content, isEnabled, or both to update a chunk.");
    }
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(
        context,
        `/chunks/${encodeId(input.knowledgeId, "knowledgeId")}/${encodeId(input.chunkId, "chunkId")}`,
        { method: "PUT", body },
      ),
      "WeKnora updated chunk",
    );
    return compactObject({
      chunk: unwrapDataRecord(payload, "WeKnora updated chunk"),
      summaryStatus: optionalString(payload.summary_status),
      description: optionalRawString(payload.description),
    });
  },

  async delete_chunk(input, context) {
    const knowledgeId = requiredInputString(input.knowledgeId, "knowledgeId");
    const chunkId = requiredInputString(input.chunkId, "chunkId");
    const payload = optionalRecord(
      await requestWeKnoraJson(
        context,
        `/chunks/${encodeNonDotPathSegment(knowledgeId)}/${encodeNonDotPathSegment(chunkId)}`,
        { method: "DELETE" },
      ),
    );
    return compactObject({
      deleted: true as const,
      knowledgeId,
      chunkId,
      message: optionalString(payload?.message),
    });
  },

  async list_tags(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/tags`,
      {
        query: {
          page: optionalScalarString(optionalInteger(input.page)),
          page_size: optionalScalarString(optionalInteger(input.pageSize)),
          keyword: optionalString(input.keyword),
        },
      },
    );
    const paged = unwrapPagedRecords(payload, "WeKnora tags");
    return compactObject({
      tags: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async create_tag(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/tags`,
      {
        method: "POST",
        body: compactObject({
          name: requiredInputString(input.name, "name"),
          color: optionalString(input.color),
          sort_order: optionalInteger(input.sortOrder),
        }),
      },
    );
    return { tag: unwrapDataRecord(payload, "WeKnora created tag") };
  },

  async update_tag(input, context) {
    const body = compactObject({
      name: optionalString(input.name),
      color: optionalString(input.color),
      sort_order: optionalInteger(input.sortOrder),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one of name, color, or sortOrder.");
    }
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/tags/${encodeId(input.tagId, "tagId")}`,
      { method: "PUT", body },
    );
    return { tag: unwrapDataRecord(payload, "WeKnora updated tag") };
  },

  async delete_tag(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const tagId = requiredInputString(input.tagId, "tagId");
    await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}/tags/${encodeNonDotPathSegment(tagId)}`,
      {
        method: "DELETE",
        query: {
          force: booleanString(input.force),
          content_only: booleanString(input.contentOnly),
        },
      },
    );
    return { deleted: true as const, knowledgeBaseId, tagId };
  },

  async list_faq_entries(input, context) {
    const tagIds = optionalStringArray(input.tagIds);
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/entries`,
      {
        query: {
          page: optionalScalarString(optionalInteger(input.page)),
          page_size: optionalScalarString(optionalInteger(input.pageSize)),
          tag_ids: tagIds && tagIds.length > 0 ? tagIds.join(",") : undefined,
          tag_id: optionalScalarString(optionalInteger(input.tagId)),
          keyword: optionalString(input.keyword),
          search_field: optionalString(input.searchField),
          sort_order: optionalString(input.sortOrder),
          is_enabled: booleanString(input.isEnabled),
        },
      },
    );
    const paged = unwrapPagedRecords(payload, "WeKnora FAQ entries");
    return compactObject({
      entries: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async create_faq_entry(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/entry`,
      {
        method: "POST",
        body: compactObject({
          standard_question: requiredInputString(input.standardQuestion, "standardQuestion"),
          similar_questions: optionalStringArray(input.similarQuestions),
          negative_questions: optionalStringArray(input.negativeQuestions),
          answers: optionalStringArray(input.answers),
          answer_strategy: optionalString(input.answerStrategy),
          tag_id: optionalInteger(input.tagId),
          tag_name: optionalString(input.tagName),
          is_enabled: optionalBoolean(input.isEnabled),
          is_recommended: optionalBoolean(input.isRecommended),
        }),
      },
    );
    return { entry: unwrapDataRecord(payload, "WeKnora created FAQ entry") };
  },

  async update_faq_entry(input, context) {
    const entryId = positiveInteger(input.entryId, "entryId", providerInputError);
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/entries/${entryId}`,
      {
        method: "PUT",
        body: compactObject({
          standard_question: requiredInputString(input.standardQuestion, "standardQuestion"),
          similar_questions: optionalStringArray(input.similarQuestions),
          negative_questions: optionalStringArray(input.negativeQuestions),
          answers: optionalStringArray(input.answers),
          answer_strategy: optionalString(input.answerStrategy),
          tag_id: optionalInteger(input.tagId),
          tag_name: optionalString(input.tagName),
          is_enabled: optionalBoolean(input.isEnabled),
          is_recommended: optionalBoolean(input.isRecommended),
        }),
      },
    );
    return { entry: unwrapDataRecord(payload, "WeKnora updated FAQ entry") };
  },

  async delete_faq_entries(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const ids = requiredArray(input.ids, "ids", providerInputError).map((item) =>
      positiveInteger(item, "ids", providerInputError),
    );
    if (ids.length === 0) {
      throw providerInputError("ids must contain at least one FAQ entry ID.");
    }
    await requestWeKnoraJson(context, `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}/faq/entries`, {
      method: "DELETE",
      body: { ids },
    });
    return { deleted: true as const, knowledgeBaseId, ids };
  },

  async search_faq(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/search`,
      {
        method: "POST",
        body: compactObject({
          query_text: requiredInputString(input.queryText, "queryText"),
          vector_threshold: optionalNumber(input.vectorThreshold),
          match_count: optionalInteger(input.matchCount),
          first_priority_tag_ids: Array.isArray(input.firstPriorityTagIds) ? input.firstPriorityTagIds : undefined,
          second_priority_tag_ids: Array.isArray(input.secondPriorityTagIds) ? input.secondPriorityTagIds : undefined,
          only_recommended: optionalBoolean(input.onlyRecommended),
        }),
      },
    );
    return { entries: unwrapDataArray(payload, "WeKnora FAQ search") };
  },

  async list_wiki_pages(input, context) {
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(
        context,
        `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages`,
        {
          query: {
            page: optionalScalarString(optionalInteger(input.page)),
            page_size: optionalScalarString(optionalInteger(input.pageSize)),
            query: optionalString(input.query),
            page_type: optionalString(input.pageType),
            status: optionalString(input.status),
            category_path: optionalString(input.categoryPath),
            folder_id: optionalRawString(input.folderId),
            sort_by: optionalString(input.sortBy),
            sort_order: optionalString(input.sortOrder),
          },
        },
      ),
      "WeKnora wiki pages",
    );
    const data = optionalRecord(payload.data) ?? payload;
    return compactObject({
      pages: objectArray(looseArray(data.pages ?? data.data), "WeKnora wiki pages", providerResponseError),
      total: optionalInteger(data.total) ?? null,
      page: optionalInteger(data.page) ?? null,
      pageSize: optionalInteger(data.page_size) ?? null,
    });
  },

  async get_wiki_page(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages/${encodeWikiSlugPath(input.slug)}`,
    );
    return { page: unwrapDataRecord(payload, "WeKnora wiki page") };
  },

  async create_wiki_page(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages`,
      {
        method: "POST",
        body: compactObject({
          title: requiredInputString(input.title, "title"),
          content: optionalRawString(input.content),
          slug: optionalString(input.slug),
          folder_id: optionalString(input.folderId),
          page_type: optionalString(input.pageType),
        }),
      },
    );
    return { page: unwrapDataRecord(payload, "WeKnora created wiki page") };
  },

  async update_wiki_page(input, context) {
    const body = compactObject({
      title: optionalString(input.title),
      content: optionalRawString(input.content),
      folder_id: optionalRawString(input.folderId),
      page_type: optionalString(input.pageType),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one wiki page field to update.");
    }
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages/${encodeWikiSlugPath(input.slug)}`,
      { method: "PUT", body },
    );
    return { page: unwrapDataRecord(payload, "WeKnora updated wiki page") };
  },

  async delete_wiki_page(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const slug = requiredInputString(input.slug, "slug");
    await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeNonDotPathSegment(knowledgeBaseId)}/wiki/pages/${encodeWikiSlugPath(slug)}`,
      { method: "DELETE" },
    );
    return { deleted: true as const, knowledgeBaseId, slug };
  },

  async search_wiki(input, context) {
    const knowledgeBaseIds = requiredStringArray(input.knowledgeBaseIds, "knowledgeBaseIds", providerInputError);
    if (knowledgeBaseIds.length === 0) {
      throw providerInputError("knowledgeBaseIds must contain at least one knowledge base ID.");
    }
    const payload = await requestWeKnoraJson(context, "/wiki-search", {
      method: "POST",
      body: compactObject({
        query: requiredInputString(input.query, "query"),
        knowledge_base_ids: knowledgeBaseIds,
        limit: optionalInteger(input.limit),
      }),
    });
    return { hits: unwrapDataArray(payload, "WeKnora wiki search") };
  },

  async list_agents(_input, context) {
    const payload = await requestWeKnoraJson(context, "/agents");
    return { agents: unwrapDataArray(payload, "WeKnora agents") };
  },

  async list_sessions(input, context) {
    const payload = await requestWeKnoraJson(context, "/sessions", {
      query: {
        page: optionalScalarString(optionalInteger(input.page)),
        page_size: optionalScalarString(optionalInteger(input.pageSize)),
        keyword: optionalString(input.keyword),
        source: optionalString(input.source),
        agent_id: optionalString(input.agentId),
      },
    });
    const paged = unwrapPagedRecords(payload, "WeKnora sessions");
    return compactObject({
      sessions: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async create_session(input, context) {
    const payload = await requestWeKnoraJson(context, "/sessions", {
      method: "POST",
      body: compactObject({
        title: optionalRawString(input.title),
        description: optionalRawString(input.description),
      }),
    });
    return { session: unwrapDataRecord(payload, "WeKnora created session") };
  },

  async get_session(input, context) {
    const payload = await requestWeKnoraJson(context, `/sessions/${encodeId(input.sessionId, "sessionId")}`);
    return { session: unwrapDataRecord(payload, "WeKnora session") };
  },

  async delete_session(input, context) {
    const sessionId = requiredInputString(input.sessionId, "sessionId");
    const payload = optionalRecord(
      await requestWeKnoraJson(context, `/sessions/${encodeNonDotPathSegment(sessionId)}`, {
        method: "DELETE",
      }),
    );
    return compactObject({
      deleted: true as const,
      sessionId,
      message: optionalString(payload?.message),
    });
  },

  async load_session_messages(input, context) {
    const payload = await requestWeKnoraJson(context, `/messages/${encodeId(input.sessionId, "sessionId")}/load`, {
      query: {
        limit: optionalScalarString(optionalInteger(input.limit)),
        before_time: optionalString(input.beforeTime),
        resource_urls: optionalString(input.resourceUrls),
      },
    });
    return { messages: unwrapDataArray(payload, "WeKnora session messages") };
  },

  async ask_knowledge(input, context) {
    const sessionId = requiredInputString(input.sessionId, "sessionId");
    const agentEnabled = optionalBoolean(input.agentEnabled) === true;
    const pathPrefix = agentEnabled ? "/agent-chat" : "/knowledge-chat";
    const body = compactObject({
      query: requiredInputString(input.query, "query"),
      knowledge_base_ids: optionalStringArray(input.knowledgeBaseIds),
      knowledge_ids: optionalStringArray(input.knowledgeIds),
      tag_ids: optionalStringArray(input.tagIds),
      agent_enabled: optionalBoolean(input.agentEnabled),
      agent_id: optionalString(input.agentId),
      agent_source_tenant_id: optionalInteger(input.agentSourceTenantId),
      web_search_enabled: optionalBoolean(input.webSearchEnabled),
      summary_model_id: optionalString(input.summaryModelId),
      reasoning_effort: optionalString(input.reasoningEffort),
      disable_title: optionalBoolean(input.disableTitle),
      channel: optionalString(input.channel),
    });
    return requestWeKnoraChatStream(
      context,
      `${pathPrefix}/${encodeNonDotPathSegment(sessionId)}`,
      sessionId,
      body,
      optionalString(input.resourceUrls),
    );
  },
};
