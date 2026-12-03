import type { TransitFileWriter } from "../../core/types.ts";

import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import {
  parseProviderJsonBodyText,
  providerInputError,
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderTextBody,
  requiredInputString,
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

export function buildWeKnoraUrl(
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

export function buildWeKnoraHeaders(context: WeKnoraContext, accept: string, isJsonBody: boolean): Headers {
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

export async function requestWeKnoraJson(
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
