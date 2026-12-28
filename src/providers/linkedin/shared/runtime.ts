import { optionalRecord, optionalString } from "../../../core/cast.ts";
import { ProviderRequestError, providerUserAgent } from "../../provider-runtime.ts";

export const linkedinApiVersion = "202605";

/**
 * Mentions and hashtag templates, word hashtags, then any single character the `little` format reserves.
 * The first two groups are markup LinkedIn should parse; only the reserved characters are escaped.
 */
const littleTextToken =
  /@\[[^\]]*\]\(urn:li:(?:person|organization):[\w-]+\)|\{hashtag\|\\?[#\uFF03]\|[^{}|]+\}|(?<=^|[\s([{"'\u201C\u2018])#[\p{L}\p{M}\p{N}_]+|[|{}@[\]()<>#\\*_~]/gu;

/**
 * Escape plain text for the Posts API `commentary` field, which LinkedIn parses as `little` text.
 * Hashtags, `@[Name](urn)` mentions, and `{hashtag|#|tag}` templates keep working.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 */
export function escapeLinkedinCommentary(text: string): string {
  return text.replace(littleTextToken, (token) => (token.length > 1 ? token : `\\${token}`));
}

export function buildLinkedinRestHeaders(
  accessToken: string,
  headers: Record<string, string> = {},
): Record<string, string> {
  return {
    "accept": "application/json",
    "authorization": `Bearer ${accessToken}`,
    "content-type": "application/json",
    "linkedin-version": linkedinApiVersion,
    "user-agent": providerUserAgent,
    "x-restli-protocol-version": "2.0.0",
    ...headers,
  };
}

export async function readLinkedinResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

export function createLinkedinError(status: number, payload: unknown): ProviderRequestError {
  const record = optionalRecord(payload);
  const message =
    optionalString(record?.message) ??
    optionalString(record?.error_description) ??
    optionalString(record?.error) ??
    "LinkedIn API request failed";

  if (status === 401 || status === 403) {
    return new ProviderRequestError(status, message, payload, "provider_error");
  }
  if (status >= 400 && status < 500) {
    return new ProviderRequestError(status, message, payload);
  }
  return new ProviderRequestError(status >= 500 ? status : 502, message, payload);
}
