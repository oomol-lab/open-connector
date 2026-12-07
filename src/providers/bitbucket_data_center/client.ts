import type { QueryValue } from "../../core/request.ts";
import type { ResolvedCredential } from "../../core/types.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { optionalObjectArray, optionalRecord, optionalString } from "../../core/cast.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed, queryParams } from "../../core/request.ts";
import {
  basicAuthorizationHeader,
  parseProviderJsonBodyText,
  providerInputError,
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderTextBody,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const label = "Bitbucket Data Center";

export interface BitbucketDataCenterContext extends ProviderRequestContext {
  /** Instance root including any context path, without a trailing slash. */
  baseUrl: string;
  authorization: string;
  /** Slug of the connected user, known only when the credential names a user. */
  userSlug?: string;
}

interface BitbucketRequest {
  /** Encoded path below `/rest/`, such as `api/latest/projects`. */
  path: string;
  method?: "GET" | "POST" | "PUT";
  query?: Record<string, QueryValue>;
  body?: Record<string, unknown>;
  accept?: string;
  /** Set while checking a new credential, so a rejection reads as a form error. */
  validating?: boolean;
}

/** Normalize a user-supplied instance URL, accepting a pasted REST API URL. */
export function normalizeBitbucketBaseUrl(
  value: unknown,
  allowPrivateNetwork: boolean = isPrivateNetworkAccessAllowed(),
): string {
  const instanceUrl = optionalString(value);
  if (!instanceUrl) {
    throw providerInputError("baseUrl is required");
  }
  const url = assertPublicHttpUrl(instanceUrl, {
    fieldName: "baseUrl",
    createError: providerInputError,
    allowPrivateNetwork,
  });
  if (url.username || url.password) {
    throw providerInputError("baseUrl must not include credentials");
  }
  if (url.protocol === "http:" && !allowPrivateNetwork) {
    throw providerInputError("baseUrl must use https");
  }
  const contextPath = url.pathname.replace(/\/+$/u, "").replace(/\/rest(?:\/api(?:\/[^/]+)?)?$/u, "");
  return `${url.origin}${contextPath}`;
}

/**
 * Build the authorization header Atlassian documents for each kind of secret: Basic for a secret
 * that belongs to a user, Bearer for a project or repository token, which has no user.
 */
export function bitbucketAuthorization(secret: string, username: string | undefined): string {
  return username ? basicAuthorizationHeader(`${username}:${secret}`) : `Bearer ${secret}`;
}

/** Resolve the instance and authorization that a stored connection points at. */
export function resolveBitbucketConnection(
  credential: Extract<ResolvedCredential, { authType: "api_key" }>,
): Pick<BitbucketDataCenterContext, "baseUrl" | "authorization" | "userSlug"> {
  return {
    baseUrl: normalizeBitbucketBaseUrl(credential.values.baseUrl),
    authorization: bitbucketAuthorization(credential.apiKey, optionalString(credential.values.username)),
    userSlug: optionalString(credential.metadata.userSlug),
  };
}

/** Send a request and parse its JSON body; an empty body becomes null. */
export function requestBitbucketJson(context: BitbucketDataCenterContext, request: BitbucketRequest): Promise<unknown> {
  return requestBitbucket(context, request, readBitbucketJson);
}

/** Read a successful response as JSON; an empty body becomes null. */
export async function readBitbucketJson(response: Response, signal: AbortSignal): Promise<unknown> {
  return parseProviderJsonBodyText(await readProviderTextBody(response, `${label} response`, undefined, signal), {
    emptyBody: null,
    invalidJsonMessage: `${label} returned a response that is not JSON. Check that the instance URL is the Bitbucket root.`,
  });
}

/** Send a request and hand the successful response to `read` within the request's time budget. */
export function requestBitbucket<T>(
  context: BitbucketDataCenterContext,
  request: BitbucketRequest,
  read: (response: Response, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return runProviderRequest({ signal: context.signal, label }, async (signal) => {
    const url = new URL(`${context.baseUrl}/rest/${request.path}`);
    setSearchParams(url, queryParams(request.query ?? {}));
    const headers = new Headers({
      "accept": request.accept ?? "application/json",
      "authorization": context.authorization,
      "user-agent": providerUserAgent,
    });
    if (request.body) {
      headers.set("content-type", "application/json");
    }
    const response = await context.fetcher(url, {
      method: request.method ?? "GET",
      headers,
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal,
    });
    if (!response.ok) {
      throw await readBitbucketError(response, { signal, validating: request.validating });
    }
    return read(response, signal);
  });
}

interface ReadBitbucketErrorOptions {
  signal?: AbortSignal;
  validating?: boolean;
}

/** Turn a failed response into an error carrying Bitbucket's own messages. */
export async function readBitbucketError(
  response: Response,
  options: ReadBitbucketErrorOptions = {},
): Promise<ProviderRequestError> {
  const payload = optionalRecord(await readProviderErrorBody(response, label, options.signal));
  const messages = optionalObjectArray(payload?.errors).flatMap((error) => {
    const message = optionalString(error.message);
    const field = optionalString(error.context);
    return message ? [field ? `${field}: ${message}` : message] : [];
  });
  const message = messages.join(" ") || `${label} request failed with HTTP ${response.status}`;
  const details = withRetryAfterSeconds(response, payload);
  if (response.status !== 401 && response.status !== 403) {
    return new ProviderRequestError(response.status, message, details);
  }
  return new ProviderRequestError(
    options.validating ? 400 : response.status,
    // Bitbucket answers 401 both for a rejected credential and for a missing permission.
    response.status === 401 ? `${message} The credential was rejected or lacks permission.` : message,
    details,
  );
}
