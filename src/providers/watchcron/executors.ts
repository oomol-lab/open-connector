import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { looseArray, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerInputError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "watchcron";
const providerName = "WatchCron";
const apiBaseUrl = "https://watchcron.com/api/v1";

type WatchCronResource = "checks" | "http-monitors";

interface WatchCronRequest {
  path: string;
  method?: "GET" | "POST" | "PATCH";
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

type WatchCronActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

function requestWatchCron(context: ApiKeyProviderContext, input: WatchCronRequest): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: providerName }, async (signal) => {
    const url = new URL(`${apiBaseUrl}/${input.path}`);
    setSearchParams(
      url,
      Object.fromEntries(
        Object.entries(input.query ?? {}).map(([key, value]) => [key, value === undefined ? undefined : String(value)]),
      ),
    );
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    });
    if (input.body) headers.set("content-type", "application/json");
    const response = await context.fetcher(url, {
      method: input.method ?? "GET",
      headers,
      body: input.body ? JSON.stringify(input.body) : undefined,
      // Fixed API origin; a redirect must never replay the key or a write.
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      throw await readWatchCronError(response, input.phase ?? "execute", signal);
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: `${providerName} returned invalid JSON`,
    });
    return requiredResponseRecord(payload, `${providerName} response`);
  });
}

/** Errors are `{ error }`, or `{ message, errors }` with messages per field when validation fails. */
async function readWatchCronError(
  response: Response,
  phase: ProviderRequestPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const body = optionalRecord(payload);
  const fields = Object.values(optionalRecord(body?.errors) ?? {})
    .flatMap((messages) => looseArray(messages).map(optionalString))
    .filter(Boolean);
  const message =
    fields.length > 0
      ? fields.join(" ")
      : (optionalString(body?.error) ??
        optionalString(body?.message) ??
        `${providerName} request failed with HTTP ${response.status}`);
  // A key that is refused while it is being connected is a form error, not a reason to reconnect.
  const refusedKey = response.status === 401 || response.status === 403;
  const status = phase === "validate" && refusedKey ? 400 : response.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

/** Single items are wrapped in `data`; lists keep `data` next to their paging in `meta`. */
async function requestItem(context: ApiKeyProviderContext, input: WatchCronRequest): Promise<Record<string, unknown>> {
  const payload = await requestWatchCron(context, input);
  return requiredResponseRecord(payload.data, `${providerName} response data`);
}

function itemPath(resource: WatchCronResource, uuid: unknown, suffix = ""): string {
  return `${resource}/${encodeNonDotPathSegment(requiredInputString(uuid, "uuid"))}${suffix}`;
}

/**
 * Create an item. WatchCron has no idempotency key, so after a timeout or a server error the caller is told that the
 * item may exist, and where to look before trying again.
 */
async function createItem(
  context: ApiKeyProviderContext,
  resource: WatchCronResource,
  body: Record<string, unknown>,
  listAction: string,
): Promise<Record<string, unknown>> {
  try {
    return await requestItem(context, { method: "POST", path: resource, body });
  } catch (error) {
    if (!(error instanceof ProviderRequestError) || error.status < 500) {
      throw error;
    }
    throw new ProviderRequestError(
      error.status,
      `${error.message} (${providerName} may still have created it; look in ${listAction} before trying again)`,
      error.details,
      error.code,
    );
  }
}

function pauseItem(resource: WatchCronResource): WatchCronActionHandler {
  return (input, context) =>
    requestItem(context, {
      method: "PATCH",
      path: itemPath(resource, input.uuid, "/pause"),
      body: { paused: input.paused },
    });
}

function listHistory(resource: WatchCronResource, suffix: string): WatchCronActionHandler {
  return ({ uuid, ...query }, context) => requestWatchCron(context, { path: itemPath(resource, uuid, suffix), query });
}

const watchCronActionHandlers: ProviderActionHandlers<typeof service, WatchCronActionHandler> = {
  list_checks(input, context) {
    return requestWatchCron(context, { path: "checks", query: input });
  },
  get_check(input, context) {
    return requestItem(context, { path: itemPath("checks", input.uuid) });
  },
  create_check(input, context) {
    const schedule = input.schedule_type === "cron" ? "cron_expression" : "period_seconds";
    if (input[schedule] === undefined) {
      throw providerInputError(`${schedule} is required for a ${String(input.schedule_type)} schedule`);
    }
    return createItem(context, "checks", input, "list_checks");
  },
  pause_check: pauseItem("checks"),
  list_check_pings: listHistory("checks", "/pings"),
  list_http_monitors(input, context) {
    return requestWatchCron(context, { path: "http-monitors", query: input });
  },
  get_http_monitor(input, context) {
    return requestItem(context, { path: itemPath("http-monitors", input.uuid) });
  },
  create_http_monitor(input, context) {
    return createItem(context, "http-monitors", input, "list_http_monitors");
  },
  pause_http_monitor: pauseItem("http-monitors"),
  list_http_monitor_logs: listHistory("http-monitors", "/logs"),
};

// No generic proxy: the same key can delete checks and monitors together with their history.
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, watchCronActionHandlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    // The API has no account endpoint, so the smallest list proves that the key works.
    await requestWatchCron(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "checks", query: { per_page: 1 }, phase: "validate" },
    );
    return {
      profile: { displayName: `${providerName} project` },
      metadata: { validationEndpoint: "/api/v1/checks" },
    };
  },
};
