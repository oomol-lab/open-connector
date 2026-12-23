import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  readProviderErrorBody,
  requiredInputString,
  requiredResponseString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "gainflow";
const providerName = "Gainflow";
const apiBaseUrl = "https://api.gainflow.ai/v1";
// These requests load the target page before they answer, so they can outlast the shared default timeout.
const pageRequestTimeoutMs = 120_000;

interface GainflowRequest {
  path: string;
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: Record<string, QueryValue>;
  body?: Record<string, unknown>;
  timeoutMs?: number;
  phase?: ProviderRequestPhase;
}

async function requestGainflow(
  context: ApiKeyProviderContext,
  input: GainflowRequest,
): Promise<Record<string, unknown>> {
  const payload = await runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.timeoutMs },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        fetcher: context.fetcher,
        headers: { authorization: `Bearer ${context.apiKey}` },
        signal,
        path: input.path,
        method: input.method,
        query: input.query,
        body: input.body,
        phase: input.phase,
        readError: readGainflowError,
      }),
  );
  return objectPayload(payload, providerName);
}

/** Gainflow answers with RFC 9457 problem details: a general `title`, an optional `detail` and a stable `code`. */
async function readGainflowError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const problem = optionalRecord(payload);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(problem?.detail) ?? optionalString(problem?.title) ?? fallback.message;
  // The shared mapping turns a 404 into a 400; keep it so callers can tell a missing monitor from bad input.
  const status = response.status === 404 ? 404 : fallback.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

function postPageRequest(path: string): ProviderRuntimeHandler<ApiKeyProviderContext> {
  return (input, context) => requestGainflow(context, { path, body: input, timeoutMs: pageRequestTimeoutMs });
}

function monitorPath(input: Record<string, unknown>): string {
  return `/monitors/${encodeNonDotPathSegment(requiredInputString(input.monitor_id, "monitor_id"))}`;
}

function paginationQuery(input: Record<string, unknown>): Record<string, QueryValue> {
  return { limit: optionalInteger(input.limit), cursor: optionalString(input.cursor) };
}

const handlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  get_account_balance(_input, context) {
    return requestGainflow(context, { path: "/account/balance" });
  },
  scrape_url: postPageRequest("/scrape"),
  search_web: postPageRequest("/search"),
  map_site: postPageRequest("/map"),
  lookup_brand: postPageRequest("/brands/lookup"),
  preview_monitor(input, context) {
    return requestGainflow(context, {
      path: "/monitors",
      body: { ...input, dry_run: true },
      timeoutMs: pageRequestTimeoutMs,
    });
  },
  create_monitor: postPageRequest("/monitors"),
  list_monitors(input, context) {
    return requestGainflow(context, { path: "/monitors", query: paginationQuery(input) });
  },
  get_monitor(input, context) {
    return requestGainflow(context, { path: monitorPath(input) });
  },
  update_monitor(input, context) {
    const { monitor_id: _monitorId, ...changes } = input;
    return requestGainflow(context, { path: monitorPath(input), method: "PATCH", body: changes });
  },
  delete_monitor(input, context) {
    return requestGainflow(context, { path: monitorPath(input), method: "DELETE" });
  },
  run_monitor(input, context) {
    return requestGainflow(context, { path: `${monitorPath(input)}/run`, method: "POST" });
  },
  list_monitor_events(input, context) {
    return requestGainflow(context, { path: `${monitorPath(input)}/events`, query: paginationQuery(input) });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers);

export const credentialValidators: CredentialValidators = {
  // Reading the balance needs a valid key and costs no credits.
  async apiKey(input, { fetcher, signal }) {
    const account = await requestGainflow(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/account/balance", phase: "validate" },
    );
    return {
      profile: {
        accountId: requiredResponseString(account.account_id, "Gainflow account_id"),
        displayName: "Gainflow API Key",
      },
      metadata: {},
    };
  },
};
