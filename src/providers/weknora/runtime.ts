import type { TransitFileWriter } from "../../core/types.ts";
import type { StreamingMultipartBody } from "../provider-files.ts";

import { SignJWT } from "jose";
import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import { fetchUploadWithRedirects } from "../provider-files.ts";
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

interface WeKnoraExternalUserConfig {
  tenantId?: string;
  tokenTenantId?: string;
  externalUserId?: string;
  externalUserHmacSecret?: string;
}

export interface WeKnoraContext extends WeKnoraExternalUserConfig {
  apiKey: string;
  apiBaseUrl: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
  transitFiles?: TransitFileWriter;
}

type WeKnoraRequestPhase = "execute" | "validate" | "proxy";

interface WeKnoraRequestOptions {
  method?: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  query?: Record<string, string | readonly string[] | undefined>;
  body?: Record<string, unknown> | FormData;
  multipart?: StreamingMultipartBody;
  timeoutMs?: number;
  phase?: WeKnoraRequestPhase;
}

const requestLabel = "WeKnora";
const workspaceMismatchMessagePattern = /cannot switch workspaces|invalid x-tenant-id/iu;
const tenantRequiredCode = "TENANT_REQUIRED";
const maxExternalUserIdBytes = 128;
const externalUserTokenTtlSeconds = 300;
const externalUserTokenAudience = "weknora";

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

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Validates an optional external user ID matching WeKnora's validateExternalUserID rules. */
function normalizeWeKnoraExternalUserId(value: unknown): string | undefined {
  const raw = optionalString(value);
  if (!raw) {
    return undefined;
  }
  if (Buffer.byteLength(raw) > maxExternalUserIdBytes) {
    throw providerInputError("externalUserId must be at most 128 bytes.");
  }
  if (hasControlCharacter(raw)) {
    throw providerInputError("externalUserId must not contain control characters.");
  }
  return raw;
}

/** Resolves and validates optional external user principal configuration for WeKnora requests. */
export function resolveWeKnoraExternalUserConfig(
  values: Record<string, string>,
  metadata: Record<string, unknown> = {},
): WeKnoraExternalUserConfig {
  const tenantId = normalizeWeKnoraTenantId(optionalString(values.tenantId) ?? optionalString(metadata.tenantId));
  const tokenTenantId = tenantId ?? normalizeWeKnoraTenantId(optionalString(metadata.resolvedTenantId));
  const externalUserId = normalizeWeKnoraExternalUserId(
    optionalString(values.externalUserId) ?? optionalString(metadata.externalUserId),
  );
  const externalUserHmacSecret = optionalString(values.externalUserHmacSecret);
  if (externalUserHmacSecret) {
    if (!externalUserId) {
      throw providerInputError("externalUserId is required when externalUserHmacSecret is set.");
    }
    if (!tokenTenantId) {
      throw providerInputError("tenantId is required when externalUserHmacSecret is set.");
    }
  }
  return {
    tenantId,
    tokenTenantId,
    externalUserId,
    externalUserHmacSecret,
  };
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
  const principal = resolveWeKnoraExternalUserConfig(values, metadata);
  return {
    apiKey: requiredInputString(apiKey, "apiKey"),
    apiBaseUrl: normalizeWeKnoraApiBaseUrl(rawBaseUrl),
    ...principal,
    fetcher,
    signal,
    transitFiles,
  };
}

/**
 * Parses a failed WeKnora HTTP response across actions, proxy calls, and credential validation.
 *
 * WeKnora returns either `AppError` envelopes (`{ success: false, error: { code, message, details } }`)
 * or middleware JSON (`{ error, code? }`). Authentication responses are ambiguous with tenant lookup
 * failures; both 401 responses and scoped capability/KB-allowlist 403 denials remain `provider_error`.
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

  // Tenant lookup failures use the same invalid-key response, so it cannot prove credential failure.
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

async function signWeKnoraExternalUserToken(
  externalUserId: string,
  tenantId: string,
  hmacSecret: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const parsedTenantId = Number(tenantId);
  const tenantIdClaim = Number.isSafeInteger(parsedTenantId) ? parsedTenantId : tenantId;
  return new SignJWT({ tenant_id: tenantIdClaim })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(externalUserId)
    .setAudience(externalUserTokenAudience)
    .setIssuedAt(now)
    .setExpirationTime(now + externalUserTokenTtlSeconds)
    .sign(new TextEncoder().encode(hmacSecret));
}

/** Applies direct (X-External-User-ID) or signed_token (X-External-User-Token) headers when configured. */
export async function applyWeKnoraExternalUserHeaders(
  headers: Headers,
  config: WeKnoraExternalUserConfig,
): Promise<void> {
  headers.delete("x-external-user-id");
  headers.delete("x-external-user-token");
  if (config.externalUserHmacSecret) {
    if (!config.externalUserId) {
      throw providerInputError("externalUserId is required when externalUserHmacSecret is set.");
    }
    const tokenTenantId = config.tokenTenantId ?? config.tenantId;
    if (!tokenTenantId) {
      throw providerInputError("tenantId is required when externalUserHmacSecret is set.");
    }
    headers.set(
      "x-external-user-token",
      await signWeKnoraExternalUserToken(config.externalUserId, tokenTenantId, config.externalUserHmacSecret),
    );
    return;
  }
  if (config.externalUserId) {
    // Fetch accepts a ByteString, while WeKnora reads the raw header bytes as UTF-8.
    headers.set("x-external-user-id", Buffer.from(config.externalUserId).toString("latin1"));
  }
}

export async function buildWeKnoraHeaders(
  context: WeKnoraContext,
  accept: string,
  isJsonBody: boolean,
): Promise<Headers> {
  const headers = new Headers({
    "accept": accept,
    "user-agent": providerUserAgent,
    "x-api-key": context.apiKey,
  });
  if (context.tenantId) {
    headers.set("x-tenant-id", context.tenantId);
  }
  await applyWeKnoraExternalUserHeaders(headers, context);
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
  const multipart = options.multipart;
  const body = rawBody instanceof FormData ? rawBody : rawBody !== undefined ? JSON.stringify(rawBody) : undefined;
  const isJsonBody = !multipart && rawBody !== undefined && !(rawBody instanceof FormData);
  const phase = options.phase ?? "execute";

  return runProviderRequest(
    { signal: context.signal, label: requestLabel, timeoutMs: options.timeoutMs },
    async (signal) => {
      const headers = await buildWeKnoraHeaders(context, "application/json", isJsonBody);
      let response: Response;
      if (multipart) {
        headers.set("content-type", multipart.contentType);
        response = await fetchUploadWithRedirects(
          context.fetcher,
          url.toString(),
          {
            method: options.method ?? "POST",
            headers,
            signal,
          },
          multipart.openBody,
          multipart.contentLength,
        );
      } else {
        response = await context.fetcher(url, {
          method: options.method ?? (rawBody !== undefined ? "POST" : "GET"),
          headers,
          body,
          signal,
        });
      }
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
