import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { looseArray, optionalBoolean, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment, queryParams } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerInputError,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  readProviderJsonBody,
  readProviderErrorBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "socialtap";
const apiBaseUrl = "https://socialtap.dev";

/** Reads that retry through other routes can pass the 30 second default. */
const requestTimeoutMs = 60_000;
/** Speech-to-text on long media can take minutes, and call_endpoint may reach a transcript endpoint. */
const longRequestTimeoutMs = 300_000;
const endpointIdPattern = /^([a-z0-9]+)\.([a-z0-9_]+)$/;

type Handler = ProviderRuntimeHandler<ApiKeyProviderContext>;
type RequestPhase = "validate" | "execute";

/** A successful SocialTap answer: `data`, `page` on list endpoints, and the request details. */
interface SocialtapAnswer {
  data: unknown;
  page: Record<string, unknown> | undefined;
  meta: Record<string, unknown> | undefined;
}

const socialtapActionHandlers: ProviderActionHandlers<"socialtap", Handler> = {
  async get_account(_input, context) {
    const account = await readAccount(context, "execute");
    return { id: account.id, plan: account.plan, balance: account.balance, available: account.available };
  },
  async get_profile(input, context) {
    const answer = await socialtapRequest(endpointPath(input.platform, "profile"), context, {
      handle: requiredInputString(input.handle, "handle"),
    });
    return { profile: requiredResponseRecord(answer.data, "SocialTap profile"), meta: readMeta(answer.meta) };
  },
  async list_posts(input, context) {
    const answer = await socialtapRequest(endpointPath(input.platform, "posts"), context, {
      handle: requiredInputString(input.handle, "handle"),
      since: optionalString(input.since),
      until: optionalString(input.until),
      ...listQuery(input),
    });
    return { posts: readItems(answer), page: readPage(answer.page), meta: readMeta(answer.meta) };
  },
  async get_post(input, context) {
    const answer = await socialtapRequest(endpointPath(input.platform, "post"), context, {
      url: requiredInputString(input.url, "url"),
    });
    return { post: requiredResponseRecord(answer.data, "SocialTap post"), meta: readMeta(answer.meta) };
  },
  async list_comments(input, context) {
    const answer = await socialtapRequest(endpointPath(input.platform, "comments"), context, {
      url: requiredInputString(input.url, "url"),
      ...listQuery(input),
    });
    return { comments: readItems(answer), page: readPage(answer.page), meta: readMeta(answer.meta) };
  },
  async get_transcript(input, context) {
    const answer = await socialtapRequest(
      endpointPath(input.platform, "transcript"),
      context,
      {
        url: requiredInputString(input.url, "url"),
        lang: optionalString(input.lang),
        transcribe_audio: optionalBoolean(input.transcribe_audio),
      },
      "execute",
      longRequestTimeoutMs,
    );
    return { transcript: requiredResponseRecord(answer.data, "SocialTap transcript"), meta: readMeta(answer.meta) };
  },
  async search_posts(input, context) {
    const answer = await socialtapRequest(endpointPath(input.platform, "search_posts"), context, {
      query: requiredInputString(input.query, "query"),
      ...listQuery(input),
    });
    return { posts: readItems(answer), page: readPage(answer.page), meta: readMeta(answer.meta) };
  },
  async search_ads(input, context) {
    const answer = await socialtapRequest(endpointPath(input.platform, "search_ads"), context, {
      query: requiredInputString(input.query, "query"),
      country: optionalString(input.country),
      ...listQuery(input),
    });
    return { ads: readItems(answer), page: readPage(answer.page), meta: readMeta(answer.meta) };
  },
  async call_endpoint(input, context) {
    const match = endpointIdPattern.exec(requiredInputString(input.endpoint, "endpoint"));
    if (!match) {
      throw providerInputError("endpoint must be an endpoint ID such as tiktok.comments");
    }
    const query: Record<string, QueryValue> = {};
    for (const [name, value] of Object.entries(optionalRecord(input.params) ?? {})) {
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        throw providerInputError(`params.${name} must be a string, number or boolean`);
      }
      query[name] = value;
    }
    const answer = await socialtapRequest(
      endpointPath(match[1], match[2]!),
      context,
      query,
      "execute",
      longRequestTimeoutMs,
    );
    return { data: answer.data, page: answer.page ? readPage(answer.page) : null, meta: readMeta(answer.meta) };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, socialtapActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_header", name: "x-api-key" },
  skipDnsValidation: true,
  readError: async (response) =>
    socialtapRequestError(
      response.status,
      withRetryAfterSeconds(response, await readProviderErrorBody(response, "SocialTap")),
      "execute",
    ),
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await readAccount({ apiKey: input.apiKey, fetcher, signal }, "validate");
    const accountId = optionalString(account.id);
    return {
      profile: {
        accountId: accountId ?? "socialtap-api-key",
        displayName: optionalString(account.email) ?? accountId ?? "SocialTap API Key",
      },
      metadata: { apiBaseUrl, validationEndpoint: "/v1/account", balance: optionalInteger(account.balance) },
    };
  },
};

/** Read the account the key belongs to. The account route is free to call. */
async function readAccount(context: ApiKeyProviderContext, phase: RequestPhase): Promise<Record<string, unknown>> {
  const answer = await socialtapRequest("/v1/account", context, {}, phase);
  return requiredResponseRecord(answer.data, "SocialTap account");
}

/** The path of one endpoint: every SocialTap endpoint is `GET /v1/<platform>/<name>`. */
function endpointPath(platform: unknown, name: string): string {
  return `/v1/${encodePathSegment(requiredInputString(platform, "platform"))}/${name}`;
}

/** The paging inputs every list action shares. */
function listQuery(input: Record<string, unknown>): Record<string, QueryValue> {
  return { limit: optionalInteger(input.limit), cursor: optionalString(input.cursor) };
}

/** The items of a list answer. */
function readItems(answer: SocialtapAnswer): unknown[] {
  if (!Array.isArray(answer.data)) {
    throw providerResponseError("SocialTap returned a list answer without a list of items");
  }
  return answer.data;
}

function readPage(page: Record<string, unknown> | undefined): Record<string, unknown> {
  return {
    hasMore: optionalBoolean(page?.has_more) ?? false,
    nextCursor: optionalString(page?.next_cursor) ?? null,
    endReason: optionalString(page?.end_reason) ?? null,
  };
}

function readMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> {
  return {
    warnings: looseArray(meta?.warnings),
    requestId: optionalString(meta?.request_id) ?? "",
    platform: optionalString(meta?.platform) ?? "",
    source: optionalString(meta?.source) ?? "",
    cached: optionalBoolean(meta?.is_cached) ?? false,
    creditsCharged: optionalInteger(meta?.credits_charged) ?? 0,
    creditsRemaining: optionalInteger(meta?.credits_remaining) ?? null,
  };
}

/** Send one GET request and read its envelope. */
async function socialtapRequest(
  path: string,
  context: ApiKeyProviderContext,
  query: Record<string, QueryValue> = {},
  phase: RequestPhase = "execute",
  timeoutMs: number = requestTimeoutMs,
): Promise<SocialtapAnswer> {
  return runProviderRequest({ label: "SocialTap", signal: context.signal, timeoutMs }, async (signal) => {
    const url = new URL(path, apiBaseUrl);
    for (const [key, value] of Object.entries(queryParams(query))) url.searchParams.set(key, value);
    const response = await context.fetcher(url.toString(), {
      headers: { "accept": "application/json", "user-agent": providerUserAgent, "x-api-key": context.apiKey },
      signal,
    });
    // An error is classified by its status even when something in front of the API answered without JSON.
    const payload = await readProviderJsonBody(response, {
      emptyBody: "",
      invalidJsonMessage: "SocialTap returned invalid JSON",
      invalidJsonFallback: response.ok ? undefined : (text) => text.slice(0, 500),
    });
    if (!response.ok) {
      throw socialtapRequestError(response.status, withRetryAfterSeconds(response, payload), phase);
    }
    const envelope = optionalRecord(payload);
    if (!envelope || !("data" in envelope)) {
      throw providerResponseError("SocialTap returned an answer without data");
    }
    return { data: envelope.data, page: optionalRecord(envelope.page), meta: optionalRecord(envelope.meta) };
  });
}

/**
 * Turn a SocialTap error answer, `{ error: { code, message, retryable, ... } }`,
 * into the execution error the runtime can express. The whole answer stays in
 * the details: it carries the request ID and a remediation for the caller.
 */
function socialtapRequestError(status: number, payload: unknown, phase: RequestPhase): ProviderRequestError {
  const error = optionalRecord(optionalRecord(payload)?.error);
  const code = optionalString(error?.code);
  const message = optionalString(error?.message) ?? `SocialTap request failed with HTTP ${status}`;
  if (status === 402) {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  const reason = optionalString(optionalRecord(error?.details)?.reason);
  const invalidKey =
    (status === 401 && code === "unauthorized") ||
    (status === 403 &&
      code === "forbidden" &&
      ["key_expired", "key_revoked", "previous_secret"].includes(reason ?? ""));
  if (invalidKey)
    return new ProviderRequestError(
      phase === "validate" ? 400 : status,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  if (code === "private_or_unavailable" || status === 400)
    return new ProviderRequestError(status, message, payload, "invalid_input");
  if (status === 429) return new ProviderRequestError(status, message, payload, "rate_limited");

  return new ProviderRequestError(
    status >= 500 ? 502 : status,
    message,
    payload,
    status === 401 || status === 403 ? "provider_error" : undefined,
  );
}
