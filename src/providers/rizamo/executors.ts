import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { queryParams } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  encodeNonDotPathSegment,
  parseProviderJsonBodyText,
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "rizamo";
const apiBaseUrl = "https://api.rizamo.com/v1";

/** Rizamo downloads and stores the file before it answers, and gives the download alone up to 30 seconds. */
const mediaImportTimeoutMs = 90_000;

type RizamoRequestPhase = "validate" | "execute";

interface RizamoRequest {
  method?: "DELETE" | "GET" | "PATCH" | "POST";
  path: string;
  query?: Record<string, QueryValue>;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
  phase?: RizamoRequestPhase;
  timeoutMs?: number;
}

const rizamoActionHandlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  list_profiles(_input, context) {
    return rizamoRequest({ path: "/profiles" }, context);
  },
  list_accounts(input, context) {
    return rizamoRequest(
      {
        path: "/accounts",
        query: {
          profileId: optionalString(input.profileId),
          status: optionalString(input.status),
          limit: optionalInteger(input.limit),
          cursor: optionalString(input.cursor),
        },
      },
      context,
    );
  },
  get_tiktok_creator_info(input, context) {
    return rizamoRequest({ path: `${accountPath(input)}/tiktok/creator-info` }, context);
  },
  list_discord_channels(input, context) {
    return rizamoRequest({ path: `${accountPath(input)}/discord/channels` }, context);
  },
  list_slack_channels(input, context) {
    return rizamoRequest({ path: `${accountPath(input)}/slack/channels` }, context);
  },
  list_pinterest_boards(input, context) {
    return rizamoRequest({ path: `${accountPath(input)}/pinterest/boards` }, context);
  },
  create_media(input, context) {
    const { idempotencyKey, ...body } = input;
    return rizamoRequest(
      {
        method: "POST",
        path: "/media",
        body,
        idempotencyKey: optionalString(idempotencyKey),
        timeoutMs: mediaImportTimeoutMs,
      },
      context,
    );
  },
  validate_post(input, context) {
    return rizamoRequest({ method: "POST", path: "/posts/validate", body: input }, context);
  },
  create_post(input, context) {
    const { idempotencyKey, ...body } = input;
    return rizamoRequest(
      { method: "POST", path: "/posts", body, idempotencyKey: optionalString(idempotencyKey) },
      context,
    );
  },
  get_post(input, context) {
    return rizamoRequest({ path: postPath(input) }, context);
  },
  list_posts(input, context) {
    return rizamoRequest(
      {
        path: "/posts",
        query: {
          status: optionalString(input.status),
          profileId: optionalString(input.profileId),
          accountId: optionalString(input.accountId),
          from: optionalString(input.from),
          to: optionalString(input.to),
          q: optionalString(input.q),
          order: optionalString(input.order),
          limit: optionalInteger(input.limit),
          cursor: optionalString(input.cursor),
        },
      },
      context,
    );
  },
  update_post(input, context) {
    const { postId: _postId, ...body } = input;
    return rizamoRequest({ method: "PATCH", path: postPath(input), body }, context);
  },
  publish_post(input, context) {
    return rizamoRequest(
      { method: "POST", path: `${postPath(input)}/publish`, idempotencyKey: optionalString(input.idempotencyKey) },
      context,
    );
  },
  delete_post(input, context) {
    return rizamoRequest({ method: "DELETE", path: postPath(input) }, context);
  },
  get_analytics_overview(input, context) {
    return rizamoRequest(
      {
        path: "/analytics/overview",
        query: {
          ...analyticsPeriodQuery(input),
          attribution: optionalString(input.attribution),
          interval: optionalString(input.interval),
        },
      },
      context,
    );
  },
  list_post_performance(input, context) {
    return rizamoRequest(
      {
        path: "/analytics/posts",
        query: {
          ...analyticsPeriodQuery(input),
          sort: optionalString(input.sort),
          order: optionalString(input.order),
          limit: optionalInteger(input.limit),
          offset: optionalInteger(input.offset),
        },
      },
      context,
    );
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, rizamoActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  readError: (response) => readRizamoResponseError(response, "execute"),
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    await rizamoRequest({ path: "/profiles", phase: "validate" }, { apiKey: input.apiKey, fetcher, signal });
    return {
      profile: { accountId: "api_key", displayName: "Rizamo API Key" },
      metadata: { apiBaseUrl },
    };
  },
};

function accountPath(input: Record<string, unknown>): string {
  return `/accounts/${encodeNonDotPathSegment(requiredInputString(input.accountId, "accountId"))}`;
}

function postPath(input: Record<string, unknown>): string {
  return `/posts/${encodeNonDotPathSegment(requiredInputString(input.postId, "postId"))}`;
}

function analyticsPeriodQuery(input: Record<string, unknown>): Record<string, QueryValue> {
  return {
    days: optionalInteger(input.days),
    from: optionalString(input.from),
    to: optionalString(input.to),
    profileId: optionalString(input.profileId),
    timeZone: optionalString(input.timeZone),
  };
}

async function rizamoRequest(request: RizamoRequest, context: ApiKeyProviderContext): Promise<Record<string, unknown>> {
  const options = { label: "Rizamo", signal: context.signal, timeoutMs: request.timeoutMs };
  return runProviderRequest(options, async (signal) => {
    const url = new URL(`${apiBaseUrl}${request.path}`);
    for (const [key, value] of Object.entries(queryParams(request.query ?? {}))) url.searchParams.set(key, value);
    const headers: Record<string, string> = {
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    };
    if (request.body) headers["content-type"] = "application/json";
    if (request.idempotencyKey) headers["idempotency-key"] = request.idempotencyKey;
    const response = await context.fetcher(url.toString(), {
      method: request.method ?? "GET",
      headers,
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal,
    });
    if (!response.ok) {
      throw await readRizamoResponseError(response, request.phase ?? "execute", signal);
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "Rizamo returned invalid JSON",
    });
    return requiredResponseRecord(payload, "Rizamo response");
  });
}

/**
 * Rizamo answers every failure with `{ error: { code, message }, requestId }`, and the message says what to change.
 * A 403 is a valid key without the scope the message names, so only a 401 asks for a new credential.
 */
async function readRizamoResponseError(
  response: Response,
  phase: RizamoRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const text = await readProviderErrorTextBody(response, "Rizamo error response", signal);
  const payload = parseProviderJsonBodyText(text, {
    emptyBody: null,
    invalidJsonMessage: "Rizamo returned invalid JSON",
    invalidJsonFallback: (body) => body.slice(0, 500),
  });
  const error = optionalRecord(optionalRecord(payload)?.error);
  const code = optionalString(error?.code);
  const reason = optionalString(error?.message) ?? `Rizamo request failed with HTTP ${response.status}`;
  const message = code ? `${reason} (${code})` : reason;
  const details = withRetryAfterSeconds(response, payload);
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, details, "invalid_input");
  }
  return new ProviderRequestError(
    response.status >= 500 && response.status !== 503 ? 502 : response.status,
    message,
    details,
    response.status === 403 ? "provider_error" : undefined,
  );
}
