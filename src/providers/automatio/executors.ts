import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "automatio";
const providerName = "Automatio";
const apiBaseUrl = "https://automatio.ai/api/v1";

/** A heavy page needs longer than the shared 30 seconds. */
const pageTimeoutMs = 120_000;
const defaultScreenshotTimeoutSeconds = 15;
/** Browser start, rendering and storing on top of the page load, which the API limits separately. */
const screenshotGraceSeconds = 60;

interface AutomatioRequest {
  path: string;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
  timeoutMs?: number;
}

type AutomatioActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

function requestAutomatio(context: ApiKeyProviderContext, input: AutomatioRequest): Promise<Record<string, unknown>> {
  return runProviderRequest(
    { signal: context.signal, label: providerName, timeoutMs: input.timeoutMs },
    async (signal) => {
      const headers = new Headers({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
      });
      if (input.body) headers.set("content-type", "application/json");
      const response = await context.fetcher(`${apiBaseUrl}${input.path}`, {
        method: input.method ?? "GET",
        headers,
        body: input.body ? JSON.stringify(input.body) : undefined,
        // Fixed API origin; a redirect must never replay the key or a call that spends credits.
        redirect: "manual",
        signal,
      });
      if (!response.ok) {
        throw await readAutomatioError(response, input.phase ?? "execute", signal);
      }
      const payload = await readProviderJsonBody(response, {
        emptyBody: null,
        invalidJsonMessage: `${providerName} returned invalid JSON`,
      });
      return requiredResponseRecord(payload, `${providerName} response`);
    },
  );
}

/** API errors are `{ error, remedy?: { action } }`, where action says what the key owner can do about it. */
async function readAutomatioError(
  response: Response,
  phase: ProviderRequestPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const body = optionalRecord(payload);
  const summary = optionalString(body?.error) ?? `${providerName} request failed with HTTP ${response.status}`;
  const action = optionalString(optionalRecord(body?.remedy)?.action);
  const message = action && !summary.includes(action) ? `${summary} ${action}` : summary;
  // A key that is refused while it is being connected is a form error, not a reason to reconnect.
  const refusedKey = response.status === 401 || response.status === 403;
  const status = phase === "validate" && refusedKey ? 400 : response.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

function taskPath(value: unknown): string {
  const id = requiredInputString(value, "jobId");
  if (id === "." || id === "..") {
    throw providerInputError("jobId must be the ID that start_task returned");
  }
  return `/agent/${encodePathSegment(id)}`;
}

const automatioActionHandlers: ProviderActionHandlers<typeof service, AutomatioActionHandler> = {
  search_web(input, context) {
    return requestAutomatio(context, { method: "POST", path: "/tools/web_search", body: input });
  },
  read_page(input, context) {
    return requestAutomatio(context, {
      method: "POST",
      path: "/tools/web_read_url",
      body: input,
      timeoutMs: pageTimeoutMs,
    });
  },
  take_screenshot(input, context) {
    const pageSeconds = optionalNumber(input.timeout) ?? defaultScreenshotTimeoutSeconds;
    return requestAutomatio(context, {
      method: "POST",
      path: "/tools/web_screenshot",
      body: input,
      timeoutMs: (pageSeconds + screenshotGraceSeconds) * 1000,
    });
  },
  start_task(input, context) {
    return requestAutomatio(context, { method: "POST", path: "/agent", body: input });
  },
  get_task(input, context) {
    return requestAutomatio(context, { path: taskPath(input.jobId) });
  },
  cancel_task(input, context) {
    return requestAutomatio(context, { method: "POST", path: `${taskPath(input.jobId)}/cancel` });
  },
  get_key_info(_input, context) {
    return requestAutomatio(context, { path: "/me" });
  },
};

// No generic proxy: the same key can reach actions beyond the ones listed here.
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, automatioActionHandlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await requestAutomatio(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/me", phase: "validate" },
    );
    const key = requiredResponseRecord(account.key, `${providerName} key`);
    const keyId = optionalString(key.id);
    return {
      profile: {
        accountId: keyId ? `${service}:${keyId}` : undefined,
        displayName: optionalString(key.name) ?? providerName,
      },
      metadata: { validationEndpoint: "/api/v1/me" },
    };
  },
};
