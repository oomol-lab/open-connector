import { optionalRecord, optionalString } from "../../../core/cast.ts";
import { ProviderRequestError, providerUserAgent } from "../../provider-runtime.ts";

export const linkedinApiVersion = "202605";

/**
 * Named mentions, hashtag templates, bare mentions, word hashtags, then any single reserved character.
 * All but the last are markup LinkedIn should parse. The first two also carry text, which is escaped.
 */
const littleTextToken =
  /(@\[)((?:\\.|[^\]\\])*)(\]\(urn:li:(?:person|organization):[\w-]+\))|(\{hashtag\|\\?[#\uFF03]\|)((?:\\.|[^{}|\\])+)(\})|@\(urn:li:(?:person|organization):[\w-]+\)|(?<![\p{L}\p{M}\p{N}_])#[\p{L}\p{M}\p{N}_]+|[|{}@[\]()<>#\\*_~]/gu;

/** Escape the text inside markup, leaving characters the caller already escaped. */
function escapeMarkupText(text: string): string {
  return text.replace(/\\[|{}@[\]()<>#\\*_~]|[|{}@[\]()<>#\\*_~]/g, (token) =>
    token.length > 1 ? token : `\\${token}`,
  );
}

/**
 * Escape plain text for the Posts API `commentary` field, which LinkedIn parses as `little` text.
 * Hashtags, `@[Name](urn)` mentions, and `{hashtag|#|tag}` templates keep working.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 */
export function escapeLinkedinCommentary(text: string): string {
  return text.replace(littleTextToken, (token, mention, name, urn, template, tag, end, offset) => {
    if (mention) return `${mention}${escapeMarkupText(name)}${urn}`;
    if (template) return `${template}${escapeMarkupText(tag)}${end}`;
    // URL fragments can also start after punctuation, as in https://example.com/#intro.
    if (token.startsWith("#") && /(?:https?:\/\/|www\.)\S*$/i.test(text.slice(0, offset))) {
      return escapeMarkupText(token);
    }
    return token.length > 1 ? token : `\\${token}`;
  });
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
