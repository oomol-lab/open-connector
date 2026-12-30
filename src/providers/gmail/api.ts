import type { ProviderErrorCode } from "../../core/provider-error-codes.ts";
import type { ExecutionContext } from "../../core/types.ts";

import { looseArray, optionalRecord, optionalString } from "../../core/cast.ts";
import {
  encodeNonDotPathSegment,
  providerInputError,
  ProviderRequestError,
  readProviderErrorTextBody,
  readRetryAfterSeconds,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const gmailApiBaseUrl = "https://gmail.googleapis.com/gmail/v1";

export interface GmailActionContext {
  userId: string;
  accessToken: string;
  fetcher: typeof fetch;
  transitFiles?: ExecutionContext["transitFiles"];
  signal?: AbortSignal;
}

export function gmailUserUrl(userId: string, ...segments: string[]): string {
  if (!userId.isWellFormed() || segments.some((segment) => !segment.isWellFormed()))
    throw providerInputError("Gmail identifiers must contain valid Unicode.");
  const path = segments.map(encodeNonDotPathSegment).join("/");
  return `${gmailApiBaseUrl}/users/${encodeNonDotPathSegment(userId)}${path ? `/${path}` : ""}`;
}

export async function sendGmailRequest(
  url: string,
  accessToken: string,
  fetcher: typeof fetch,
  init: RequestInit = {},
): Promise<Response> {
  const requestInit = buildGmailRequestInit(accessToken, init);
  const response = await fetcher(url, requestInit);
  await assertGmailResponse(response);
  return response;
}

function buildGmailRequestInit(accessToken: string, init: RequestInit) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${accessToken}`,
  };
  if (init.body) {
    headers["content-type"] = "application/json";
  }
  Object.assign(headers, init.headers);

  return {
    ...init,
    headers,
  };
}

export async function assertGmailResponse(response: Response): Promise<void> {
  if (response.ok) {
    return;
  }

  throw await readGmailError(response);
}

// Gmail answers both of these with a 403, which would otherwise read as an authorization failure.
// Per-user rate limits clear within seconds; exhausted daily or project quotas do not.
const gmailRateLimitReasons = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

const gmailExhaustedQuotaReasons = new Set(["dailyLimitExceeded", "quotaExceeded"]);

/** A Gmail API failure that also records whether the upstream reason was an exhausted quota. */
export class GmailRequestError extends ProviderRequestError {
  readonly quotaExhausted: boolean;

  constructor(
    status: number,
    message: string,
    details: unknown,
    code: ProviderErrorCode | undefined,
    quotaExhausted: boolean,
  ) {
    super(status, message, details, code);
    this.quotaExhausted = quotaExhausted;
  }
}

export async function readGmailError(response: Response): Promise<ProviderRequestError> {
  const text = await readProviderErrorTextBody(response, "gmail error response");
  let error: Record<string, unknown> | undefined;
  try {
    error = optionalRecord(optionalRecord(JSON.parse(text))?.error);
  } catch {
    // A malformed response must not expose its raw body or change status classification.
  }
  const reasons = looseArray(error?.errors).flatMap((entry) => optionalString(optionalRecord(entry)?.reason) ?? []);
  const quotaExhausted = reasons.some((reason) => gmailExhaustedQuotaReasons.has(reason));
  const rateLimited =
    response.status === 403 && (quotaExhausted || reasons.some((reason) => gmailRateLimitReasons.has(reason)));
  const retryAfterSeconds = rateLimited ? readRetryAfterSeconds(response.headers) : undefined;
  return new GmailRequestError(
    response.status,
    optionalString(error?.message) ?? `gmail request failed with ${response.status}`,
    retryAfterSeconds === undefined ? withRetryAfterSeconds(response) : { retryAfterSeconds },
    rateLimited ? "rate_limited" : undefined,
    quotaExhausted,
  );
}
