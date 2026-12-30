import type { ProviderFetch } from "../provider-runtime.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import {
  ProviderRequestError,
  parseProviderJsonBodyText,
  readProviderErrorTextBody,
  readProviderTextBody,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const graphBaseUrl = "https://graph.microsoft.com/v1.0/";
const graphOrigin = "https://graph.microsoft.com";

interface MicrosoftGraphRequestOptions {
  accessToken: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
  method?: string;
  query?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
  allowNextLink?: (pathname: string) => boolean;
  refineErrorMessage?: (code: string, message: string) => string;
  label: string;
}

/**
 * Issue one authenticated Microsoft Graph request using the shared provider transport policy.
 */
export async function microsoftGraphRequest(
  pathOrUrl: string,
  options: MicrosoftGraphRequestOptions,
): Promise<Response> {
  return runMicrosoftGraphRequest(pathOrUrl, options, (response) => response);
}

/** Read the entire bounded text body within the Graph request timeout. */
export async function microsoftGraphText(pathOrUrl: string, options: MicrosoftGraphRequestOptions): Promise<string> {
  return runMicrosoftGraphRequest(pathOrUrl, options, (response, signal) =>
    readProviderTextBody(response, options.label, undefined, signal),
  );
}

async function runMicrosoftGraphRequest<T>(
  pathOrUrl: string,
  options: MicrosoftGraphRequestOptions,
  read: (response: Response, signal: AbortSignal) => T | Promise<T>,
): Promise<T> {
  const url = buildMicrosoftGraphUrl(pathOrUrl, options.query, options.allowNextLink);
  const method = (options.method ?? (options.body === undefined ? "GET" : "POST")).toUpperCase();
  if ((method === "GET" || method === "HEAD") && options.body !== undefined) {
    throw new ProviderRequestError(400, `${options.label} ${method} request must not include a body`);
  }
  const headers = new Headers(options.headers);
  headers.set("authorization", `Bearer ${options.accessToken}`);
  if (options.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  return runProviderRequest({ signal: options.signal, label: options.label }, async (signal) => {
    const response = await options.fetcher(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal,
    });
    if (!response.ok) {
      throw await microsoftGraphResponseError(response, options, signal);
    }
    return read(response, signal);
  });
}

/**
 * Issue a Microsoft Graph request and decode its JSON response.
 */
export async function microsoftGraphJson<T>(pathOrUrl: string, options: MicrosoftGraphRequestOptions): Promise<T> {
  return runMicrosoftGraphRequest(pathOrUrl, options, async (response, signal) => {
    const text = await readProviderTextBody(response, "provider JSON response", undefined, signal);
    return parseProviderJsonBodyText(text, {
      emptyBody: null,
      invalidJsonMessage: `${options.label} returned invalid JSON`,
      invalidJsonStatus: 502,
    }) as T;
  });
}

function buildMicrosoftGraphUrl(
  pathOrUrl: string,
  query: Record<string, string | undefined> | undefined,
  allowNextLink: ((pathname: string) => boolean) | undefined,
): URL {
  // Code passes plain relative paths such as `me/messages`; anything else is a
  // caller-supplied link that must pass the allowlist. A value with any scheme
  // is parsed on its own: resolved against the base, `https:me/drive` would
  // turn into a same-origin path that never reaches the allowlist.
  const absolute = /^[a-z][a-z\d+.-]*:/i.test(pathOrUrl);
  const requiresNextLinkValidation = absolute || !/^[a-z\d]/i.test(pathOrUrl);
  const url = parseMicrosoftGraphUrl(pathOrUrl, absolute ? undefined : graphBaseUrl);
  if (url.origin !== graphOrigin || url.protocol !== "https:") {
    throw new ProviderRequestError(400, "Microsoft Graph URL must target https://graph.microsoft.com");
  }
  if (requiresNextLinkValidation && (!url.pathname.startsWith("/v1.0/") || !allowNextLink?.(url.pathname))) {
    throw new ProviderRequestError(400, "nextLink does not target an allowed Microsoft Graph endpoint");
  }
  setSearchParams(url, query ?? {});
  return url;
}

function parseMicrosoftGraphUrl(pathOrUrl: string, base: string | undefined): URL {
  try {
    return new URL(pathOrUrl, base);
  } catch {
    throw new ProviderRequestError(400, "Microsoft Graph URL must target https://graph.microsoft.com");
  }
}

async function microsoftGraphResponseError(
  response: Response,
  options: MicrosoftGraphRequestOptions,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const text = await readProviderErrorTextBody(response, `${options.label} error response`, signal);
  let code = "";
  let message = text || `${options.label} request failed with status ${response.status}`;
  if (text) {
    try {
      const payload = optionalRecord(JSON.parse(text));
      const error = optionalRecord(payload?.error);
      code = optionalString(error?.code) ?? "";
      message = optionalString(error?.message) ?? optionalString(payload?.message) ?? message;
    } catch {
      // Keep the upstream text when it is not JSON.
    }
  }
  return new ProviderRequestError(
    response.status,
    options.refineErrorMessage?.(code, message) ?? message,
    withRetryAfterSeconds(response),
  );
}
