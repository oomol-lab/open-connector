import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { sha256Hex } from "../../core/aws-sigv4.ts";
import { optionalInteger, optionalRecord, optionalString, requiredStringArray } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "a7s_analytics";
const providerName = "A7s Analytics (A7s.ai) API";
const apiBaseUrl = "https://a7s.ai/api";
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const allowedProxyEndpointPattern = /^\/sites(?:\/[^/]+\/stats\/[^/]+)?$/;
const allowedProxyPathnamePattern = /^\/api\/sites(?:\/[^/]+\/stats\/[^/]+)?$/;

interface A7sAnalyticsRequest {
  path: string;
  params?: URLSearchParams;
  phase?: ProviderRequestPhase;
}

function normalizeApiKey(apiKey: string, phase: ProviderRequestPhase): string {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw phase === "validate"
      ? providerInputError("A7s Analytics (A7s.ai) API key is required.")
      : new ProviderRequestError(
          401,
          "Configure a7s_analytics API key credentials first.",
          undefined,
          "authorization_failed",
        );
  }
  return trimmed;
}

function encodeSiteId(value: unknown): string {
  const siteId = requiredInputString(value, "site_id");
  if (
    siteId === "." ||
    siteId === ".." ||
    siteId.includes("/") ||
    siteId.includes("\\") ||
    siteId.includes("..") ||
    siteId.includes("?") ||
    siteId.includes("#")
  ) {
    throw providerInputError("site_id must be a single path segment without '/', '\\', '..', '?', or '#'.");
  }
  return encodeURIComponent(siteId);
}

function parseIsoDate(value: string, fieldName: string): string {
  if (!isoDatePattern.test(value)) {
    throw providerInputError(`${fieldName} must be a valid YYYY-MM-DD date.`);
  }
  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw providerInputError(`${fieldName} must be a valid YYYY-MM-DD calendar date.`);
  }
  return value;
}

function appendRangeParams(params: URLSearchParams, input: Record<string, unknown>): void {
  const period = optionalString(input.period);
  const from = optionalString(input.from);
  const to = optionalString(input.to);
  if ((from && !to) || (!from && to)) {
    throw providerInputError('Both "from" and "to" are required when specifying a custom date range.');
  }
  if (from && to) {
    const parsedFrom = parseIsoDate(from, "from");
    const parsedTo = parseIsoDate(to, "to");
    if (parsedTo < parsedFrom) {
      throw providerInputError('"to" must not be earlier than "from".');
    }
    params.set("from", parsedFrom);
    params.set("to", parsedTo);
  }
  if (period) {
    params.set("period", period);
  }
}

function appendFilterParams(params: URLSearchParams, input: Record<string, unknown>): void {
  if (input.filters === undefined) {
    return;
  }
  const filters = requiredStringArray(input.filters, "filters", providerInputError);
  for (const entry of filters) {
    const trimmed = entry.trim();
    if (!trimmed) {
      throw providerInputError("filters entries must be non-empty strings.");
    }
    params.append("filter", trimmed);
  }
}

function appendCommonStatsParams(params: URLSearchParams, input: Record<string, unknown>): void {
  appendRangeParams(params, input);
  const lens = optionalString(input.lens);
  if (lens) {
    params.set("lens", lens);
  }
  appendFilterParams(params, input);
}

function appendOptionalParam(params: URLSearchParams, key: string, value: unknown): void {
  const text = optionalString(value);
  if (text) {
    params.set(key, text);
  }
}

function appendBoundedIntegerParam(
  params: URLSearchParams,
  key: string,
  value: unknown,
  min: number,
  max?: number,
): void {
  if (value === undefined) {
    return;
  }
  const parsed = optionalInteger(value);
  if (parsed === undefined || parsed < min || (max !== undefined && parsed > max)) {
    throw providerInputError(
      max === undefined
        ? `${key} must be an integer >= ${min}.`
        : `${key} must be an integer between ${min} and ${max}.`,
    );
  }
  params.set(key, String(parsed));
}

function buildPathWithQuery(path: string, params?: URLSearchParams): string {
  const query = params?.toString();
  return query ? `${path}?${query}` : path;
}

/** A7s Analytics (A7s.ai) returns errors as `{ error: { code, message, parameter } }`. */
async function readA7sAnalyticsError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const details = withRetryAfterSeconds(response, payload);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const errorCode = optionalString(error?.code);
  const parameter = optionalString(error?.parameter);
  const rawMessage = optionalString(error?.message) ?? fallback.message;
  const suffixParts = [errorCode, parameter ? `parameter: ${parameter}` : undefined].filter(
    (part): part is string => part !== undefined,
  );
  const message = suffixParts.length > 0 ? `${rawMessage} (${suffixParts.join(", ")})` : rawMessage;

  if (response.status === 401) {
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      details,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  }
  if (response.status === 403) {
    if (phase === "validate") {
      return new ProviderRequestError(400, message, details, "invalid_input");
    }
    return new ProviderRequestError(
      403,
      message,
      details,
      errorCode === "revenue_hidden" ? "invalid_input" : "authorization_failed",
    );
  }
  if (response.status === 429) {
    return new ProviderRequestError(429, message, details, "rate_limited");
  }
  if (response.status === 503 || response.status === 504) {
    return new ProviderRequestError(response.status, message, details, "provider_error");
  }
  return new ProviderRequestError(response.status || fallback.status, message, details, fallback.code);
}

function requestA7sAnalytics(context: ApiKeyProviderContext, input: A7sAnalyticsRequest): Promise<unknown> {
  const phase = input.phase ?? "execute";
  const apiKey = normalizeApiKey(context.apiKey, phase);
  return runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      fetcher: context.fetcher,
      headers: { authorization: `Bearer ${apiKey}` },
      signal,
      path: buildPathWithQuery(input.path, input.params),
      phase,
      readError: readA7sAnalyticsError,
    }),
  );
}

async function listSites(
  context: ApiKeyProviderContext,
  phase?: ProviderRequestPhase,
): Promise<{ payload: Record<string, unknown>; sites: Array<Record<string, unknown>> }> {
  const payload = objectPayload(
    await requestA7sAnalytics(context, { path: "/sites", phase }),
    "A7s Analytics (A7s.ai) site list",
  );
  const entries = arrayPayload(payload.data, "A7s Analytics (A7s.ai) site list data");
  const sites: Array<Record<string, unknown>> = [];
  for (const entry of entries) {
    const record = optionalRecord(entry);
    if (!record || !optionalString(record.id)) {
      throw providerResponseError("A7s Analytics (A7s.ai) site list entry is missing a non-empty id");
    }
    sites.push(record);
  }
  return { payload, sites };
}

async function requestSiteStats(
  context: ApiKeyProviderContext,
  siteIdInput: unknown,
  endpoint: string,
  params?: URLSearchParams,
): Promise<Record<string, unknown>> {
  const siteId = encodeSiteId(siteIdInput);
  const payload = objectPayload(
    await requestA7sAnalytics(context, {
      path: `/sites/${siteId}/stats/${endpoint}`,
      params,
    }),
    `A7s Analytics (A7s.ai) ${endpoint} stats`,
  );
  if (!("data" in payload)) {
    throw providerResponseError(`A7s Analytics (A7s.ai) ${endpoint} stats response is missing data`);
  }
  return payload;
}

function isAllowedProxyEndpoint(endpoint: string): boolean {
  if (endpoint.startsWith("https://")) {
    try {
      return allowedProxyPathnamePattern.test(new URL(endpoint).pathname);
    } catch {
      return false;
    }
  }
  const pathname = endpoint.split(/[?#]/u, 1)[0]!;
  return allowedProxyEndpointPattern.test(pathname);
}

const handlers: ProviderActionHandlers<"a7s_analytics", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async list_sites(_input, context) {
    const { payload } = await listSites(context);
    return payload;
  },
  get_top_stats(input, context) {
    const params = new URLSearchParams();
    appendCommonStatsParams(params, input);
    appendOptionalParam(params, "compare", input.compare);
    return requestSiteStats(context, input.site_id, "top", params);
  },
  get_timeseries(input, context) {
    const params = new URLSearchParams();
    appendCommonStatsParams(params, input);
    appendOptionalParam(params, "metric", input.metric);
    appendOptionalParam(params, "interval", input.interval);
    return requestSiteStats(context, input.site_id, "timeseries", params);
  },
  get_breakdown(input, context) {
    const params = new URLSearchParams();
    params.set("dim", requiredInputString(input.dim, "dim"));
    appendCommonStatsParams(params, input);
    appendOptionalParam(params, "propKey", input.propKey);
    appendBoundedIntegerParam(params, "limit", input.limit, 1, 1000);
    appendBoundedIntegerParam(params, "offset", input.offset, 0);
    appendOptionalParam(params, "search", input.search);
    appendOptionalParam(params, "orderBy", input.orderBy);
    return requestSiteStats(context, input.site_id, "breakdown", params);
  },
  get_ai_readers(input, context) {
    const params = new URLSearchParams();
    appendCommonStatsParams(params, input);
    return requestSiteStats(context, input.site_id, "ai-readers", params);
  },
  get_realtime(input, context) {
    return requestSiteStats(context, input.site_id, "realtime");
  },
  get_revenue(input, context) {
    const params = new URLSearchParams();
    appendOptionalParam(params, "by", input.by);
    appendCommonStatsParams(params, input);
    return requestSiteStats(context, input.site_id, "revenue", params);
  },
  get_sessions(input, context) {
    const params = new URLSearchParams();
    appendCommonStatsParams(params, input);
    appendOptionalParam(params, "compare", input.compare);
    return requestSiteStats(context, input.site_id, "sessions", params);
  },
  get_gsc(input, context) {
    const params = new URLSearchParams();
    appendOptionalParam(params, "view", input.view);
    appendRangeParams(params, input);
    appendBoundedIntegerParam(params, "limit", input.limit, 1, 1000);
    appendBoundedIntegerParam(params, "offset", input.offset, 0);
    appendOptionalParam(params, "search", input.search);
    appendOptionalParam(params, "page", input.page);
    appendOptionalParam(params, "orderBy", input.orderBy);
    return requestSiteStats(context, input.site_id, "gsc", params);
  },
  get_cloudflare(input, context) {
    const view = optionalString(input.view);
    const kind = optionalString(input.kind);
    if (kind && view !== "paths") {
      throw providerInputError('"kind" is only supported when "view" is "paths".');
    }
    const params = new URLSearchParams();
    if (view) {
      params.set("view", view);
    }
    if (kind) {
      params.set("kind", kind);
    }
    appendRangeParams(params, input);
    appendBoundedIntegerParam(params, "limit", input.limit, 1, 1000);
    return requestSiteStats(context, input.site_id, "cloudflare", params);
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
  allowedEndpoint: isAllowedProxyEndpoint,
  customizeRequest({ credential, headers, method, url }) {
    if (method.toUpperCase() !== "GET") {
      throw providerInputError("A7s Analytics (A7s.ai) proxy only supports GET requests.");
    }
    if (!allowedProxyPathnamePattern.test(url.pathname)) {
      throw providerInputError(
        "A7s Analytics (A7s.ai) proxy only allows /api/sites and /api/sites/{site_id}/stats/{name} endpoints.",
      );
    }
    if (credential?.authType === "api_key") {
      headers.set("authorization", `Bearer ${normalizeApiKey(credential.apiKey, "execute")}`);
    }
  },
  readError: (response) => readA7sAnalyticsError(response, "execute"),
});

export const credentialValidators: CredentialValidators = {
  // GET /api/sites validates the workspace API key without consuming monthly query quota.
  async apiKey(input, { fetcher, signal }) {
    const normalizedApiKey = normalizeApiKey(input.apiKey, "validate");
    const { sites } = await listSites({ apiKey: normalizedApiKey, fetcher, signal }, "validate");
    const workspaceId = sites.map((site) => optionalString(site.workspaceId)).find((id) => id !== undefined);
    const accountId = workspaceId ? `a7s:${workspaceId}` : `a7s:key:${sha256Hex(normalizedApiKey).slice(0, 16)}`;
    const displayName = workspaceId ? `A7s Analytics · ${workspaceId}` : "A7s Analytics";
    return {
      profile: {
        accountId,
        displayName,
      },
      metadata: {
        validationEndpoint: "/sites",
        siteCount: sites.length,
      },
    };
  },
};
