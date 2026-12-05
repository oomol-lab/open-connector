import type { QueryValue } from "../../core/request.ts";
import type {
  CredentialValidationResult,
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { PollDefinition } from "../../triggers/common/poll.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment, queryParams } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import { demosmithDemoEvent } from "./trigger-on-demo-event.ts";

const service = "demosmith";
const demosmithApiBaseUrl = "https://platform.demosmith.ai/v1";
// Creating or checking a demo reads the task first, which Demosmith says can take about 30 seconds.
const demosmithTaskReadTimeoutMs = 60_000;
const defaultWaitTimeoutSeconds = 120;
// Floor for the polling pause, in case a running demo reports check_again_in_seconds as 0.
const minimumPollSeconds = 5;
// The recorder stops at input_required until someone answers, so waiting longer does not help.
const settledDemoStatuses = new Set(["completed", "failed", "canceled", "input_required"]);

type DemosmithRequestPhase = "validate" | "execute";

interface DemosmithRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, QueryValue>;
  body?: Record<string, unknown>;
  timeoutMs?: number;
  phase?: DemosmithRequestPhase;
}

export const demosmithActionHandlers: ProviderActionHandlers<
  "demosmith",
  ProviderRuntimeHandler<ApiKeyProviderContext>
> = {
  get_account(_input, context) {
    return requestRecord(context, { method: "GET", path: "/me" }, "Demosmith account");
  },
  list_demo_options(input, context) {
    return requestRecord(
      context,
      { method: "GET", path: "/options", query: { language: optionalString(input.language) } },
      "Demosmith options",
    );
  },
  check_demo_prompt(input, context) {
    return requestRecord(
      context,
      { method: "POST", path: "/demos/check", body: demoTaskBody(input), timeoutMs: demosmithTaskReadTimeoutMs },
      "Demosmith check result",
    );
  },
  create_demo(input, context) {
    return requestRecord(
      context,
      {
        method: "POST",
        path: "/demos",
        body: {
          ...demoTaskBody(input),
          options: {
            language: input.language,
            voice: input.voice,
            tone: input.tone,
            subtitles: input.subtitles,
            background_music: input.background_music,
            resolution: input.resolution,
          },
          callback_url: input.callback_url,
          metadata: input.metadata,
          idempotency_key: input.idempotency_key,
        },
        timeoutMs: demosmithTaskReadTimeoutMs,
      },
      "Demosmith demo",
    );
  },
  get_demo(input, context) {
    return getDemo(requiredInputString(input.demo_id, "demo_id"), context);
  },
  // Poll at the pace Demosmith asks for until the demo settles. When the next poll would land
  // after the timeout, return the current state at once instead of polling early.
  async wait_for_demo(input, context) {
    const demoId = requiredInputString(input.demo_id, "demo_id");
    const deadline = Date.now() + (optionalInteger(input.timeout_seconds) ?? defaultWaitTimeoutSeconds) * 1000;
    for (;;) {
      const demo = await getDemo(demoId, context);
      if (settledDemoStatuses.has(optionalString(demo.status) ?? "")) {
        return { demo, timed_out: false };
      }
      const pauseMs = Math.max(optionalInteger(demo.check_again_in_seconds) ?? 0, minimumPollSeconds) * 1000;
      if (Date.now() + pauseMs > deadline) {
        return { demo, timed_out: true };
      }
      await sleep(pauseMs, context.signal);
    }
  },
  list_demos(input, context) {
    return requestRecord(
      context,
      {
        method: "GET",
        path: "/demos",
        query: {
          status: optionalString(input.status),
          source: optionalString(input.source),
          page: optionalInteger(input.page),
          page_size: optionalInteger(input.page_size),
        },
      },
      "Demosmith demo list",
    );
  },
  cancel_demo(input, context) {
    return requestRecord(context, { method: "POST", path: `${demoPath(input)}/cancel` }, "Demosmith demo");
  },
  answer_demo_question(input, context) {
    const requestId = encodePathSegment(requiredInputString(input.request_id, "request_id"));
    return requestRecord(
      context,
      {
        method: "POST",
        path: `${demoPath(input)}/input-requests/${requestId}/answer`,
        body: { value: input.value },
      },
      "Demosmith answer result",
    );
  },
  list_demo_deliveries(input, context) {
    return requestRecord(context, { method: "GET", path: `${demoPath(input)}/deliveries` }, "Demosmith deliveries");
  },
  list_webhooks(_input, context) {
    return requestRecord(context, { method: "GET", path: "/webhooks" }, "Demosmith webhook list");
  },
  create_webhook(input, context) {
    return requestRecord(
      context,
      { method: "POST", path: "/webhooks", body: webhookEndpointBody(input) },
      "Demosmith webhook endpoint",
    );
  },
  get_webhook(input, context) {
    return requestRecord(context, { method: "GET", path: webhookPath(input) }, "Demosmith webhook endpoint");
  },
  update_webhook(input, context) {
    return requestRecord(
      context,
      { method: "PATCH", path: webhookPath(input), body: webhookEndpointBody(input) },
      "Demosmith webhook endpoint",
    );
  },
  async delete_webhook(input, context) {
    await demosmithRequest(context.apiKey, context, { method: "DELETE", path: webhookPath(input) });
    return { deleted: true, endpoint_id: input.endpoint_id };
  },
  test_webhook(input, context) {
    return requestRecord(
      context,
      { method: "POST", path: `${webhookPath(input)}/test` },
      "Demosmith webhook test result",
    );
  },
  list_webhook_deliveries(input, context) {
    return requestRecord(
      context,
      { method: "GET", path: `${webhookPath(input)}/deliveries` },
      "Demosmith webhook deliveries",
    );
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, demosmithActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: demosmithApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
});

export const triggers: readonly PollDefinition[] = [demosmithDemoEvent];

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    await demosmithRequest(input.apiKey, { fetcher, signal }, { method: "GET", path: "/me", phase: "validate" });
    return {
      profile: { displayName: "Demosmith API Key" },
      metadata: { apiBaseUrl: demosmithApiBaseUrl, validationEndpoint: "/v1/me" },
    };
  },
};

/** Build the url, task and question-answer fields shared by checking and creating a demo. */
function demoTaskBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    url: input.url,
    task: input.task,
    check_id: input.check_id,
    answers: input.answers,
    site_login: input.site_login,
  };
}

function webhookEndpointBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    url: input.url,
    events: input.events,
    description: input.description,
    enabled: input.enabled,
  };
}

function demoPath(input: Record<string, unknown>): string {
  return `/demos/${encodePathSegment(requiredInputString(input.demo_id, "demo_id"))}`;
}

function webhookPath(input: Record<string, unknown>): string {
  return `/webhooks/${encodePathSegment(requiredInputString(input.endpoint_id, "endpoint_id"))}`;
}

function getDemo(demoId: string, context: ApiKeyProviderContext): Promise<Record<string, unknown>> {
  return requestRecord(context, { method: "GET", path: `/demos/${encodePathSegment(demoId)}` }, "Demosmith demo");
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function requestRecord(
  context: ApiKeyProviderContext,
  request: DemosmithRequest,
  label: string,
): Promise<Record<string, unknown>> {
  return requiredResponseRecord(await demosmithRequest(context.apiKey, context, request), label);
}

async function demosmithRequest(
  apiKey: string,
  context: ProviderRequestContext,
  request: DemosmithRequest,
): Promise<unknown> {
  return runProviderRequest(
    { signal: context.signal, label: "Demosmith", timeoutMs: request.timeoutMs },
    async (signal) => {
      const url = new URL(`${demosmithApiBaseUrl}${request.path}`);
      setSearchParams(url, queryParams(request.query ?? {}));
      const headers: Record<string, string> = {
        "accept": "application/json",
        "authorization": `Bearer ${apiKey}`,
        "user-agent": providerUserAgent,
      };
      if (request.body) {
        headers["content-type"] = "application/json";
      }
      const response = await context.fetcher(url, {
        method: request.method,
        headers,
        body: request.body ? JSON.stringify(request.body) : undefined,
        signal,
      });
      if (!response.ok) {
        throw createDemosmithError(
          response,
          await readProviderErrorBody(response, "Demosmith", signal),
          request.phase ?? "execute",
        );
      }
      return readProviderJsonBody(response, { emptyBody: null, invalidJsonMessage: "Demosmith returned invalid JSON" });
    },
  );
}

/**
 * Map a Demosmith error envelope, `{ error: { code, message, details } }`, to
 * the runtime's error statuses. 409, 410 and 422 become input errors, because
 * the request has to change before it can succeed.
 */
function createDemosmithError(
  response: Response,
  payload: unknown,
  phase: DemosmithRequestPhase,
): ProviderRequestError {
  const error = optionalRecord(optionalRecord(payload)?.error);
  const status = response.status;
  const message = demosmithErrorMessage(error, status);
  const details = withRetryAfterSeconds(response, payload);
  if (phase === "validate" && status < 500 && status !== 429) {
    return new ProviderRequestError(400, message, details);
  }
  if (status === 401 || status === 402 || status === 403 || status === 404 || status === 429) {
    return new ProviderRequestError(status, message, details);
  }
  return new ProviderRequestError(status >= 500 ? 502 : 400, message, details);
}

function demosmithErrorMessage(error: Record<string, unknown> | undefined, status: number): string {
  const message = optionalString(error?.message) ?? `Demosmith request failed with status ${status}`;
  if (optionalString(error?.code) !== "needs_answers") {
    return message;
  }
  // The questions and check_id arrive in error.details, the same result check_demo_prompt returns.
  const checkId = optionalString(optionalRecord(error?.details)?.check_id);
  return `${message} Answer the questions in the error details, then send check_id${checkId ? ` ${checkId}` : ""} with answers.`;
}
