import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  compactObject,
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const sofyaApiBaseUrl = "https://sofya.co";

const validationPath = "/v1/billing/balance";
// A search that reads pages or writes an answer can pass the shared 30 second budget.
const requestTimeoutMs = 60_000;
// Research runs several searches and writes a report, which takes up to about a minute.
const researchTimeoutMs = 180_000;

type SofyaPhase = "validate" | "execute";
type SofyaActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface SofyaRequest {
  method: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
  timeoutMs?: number;
  phase?: SofyaPhase;
}

// Optional fields are sent only when set, so the API applies its own defaults.
export const sofyaActionHandlers: ProviderActionHandlers<"sofya", SofyaActionHandler> = {
  async search(input, context) {
    return requestSofya(context, {
      method: "POST",
      path: "/v1/search",
      timeoutMs: requestTimeoutMs,
      body: compactObject({
        query: requiredInputString(input.query, "query"),
        search_depth: optionalString(input.search_depth),
        max_results: optionalInteger(input.max_results),
        include_answer: optionalBoolean(input.include_answer),
        include_domains: optionalStringArray(input.include_domains),
        exclude_domains: optionalStringArray(input.exclude_domains),
        topic: optionalString(input.topic),
        freshness: optionalString(input.freshness),
      }),
    });
  },
  async fetch(input, context) {
    return requestSofya(context, {
      method: "POST",
      path: "/v1/fetch",
      timeoutMs: requestTimeoutMs,
      body: compactObject({
        urls: input.urls,
        include_raw_html: optionalBoolean(input.include_raw_html),
      }),
    });
  },
  async extract(input, context) {
    return requestSofya(context, {
      method: "POST",
      path: "/v1/extract",
      timeoutMs: requestTimeoutMs,
      body: {
        url: requiredInputString(input.url, "url"),
        prompt: requiredInputString(input.prompt, "prompt"),
      },
    });
  },
  async research(input, context) {
    return requestSofya(context, {
      method: "POST",
      path: "/v1/research",
      timeoutMs: researchTimeoutMs,
      body: compactObject({
        query: requiredInputString(input.query, "query"),
        topic: optionalString(input.topic),
        freshness: optionalString(input.freshness),
        max_sources: optionalInteger(input.max_sources),
      }),
    });
  },
};

/**
 * Validate a key against the balance endpoint, which is free and answers 401 for an unknown key.
 */
export async function validateSofyaCredential(
  input: { apiKey: string },
  options: { fetcher: typeof fetch; signal?: AbortSignal },
): Promise<CredentialValidationResult> {
  await requestSofya(
    { apiKey: input.apiKey, fetcher: options.fetcher, signal: options.signal },
    { method: "GET", path: validationPath, phase: "validate" },
  );
  return {
    profile: { accountId: "sofya-api-key", displayName: "Sofya API Key" },
    metadata: { apiBaseUrl: sofyaApiBaseUrl, validationEndpoint: validationPath },
  };
}

async function requestSofya(context: ApiKeyProviderContext, request: SofyaRequest): Promise<Record<string, unknown>> {
  const url = new URL(request.path, sofyaApiBaseUrl);
  const headers = new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${context.apiKey}`,
    "user-agent": providerUserAgent,
  });
  if (request.body) headers.set("content-type", "application/json");
  return runProviderRequest(
    { signal: context.signal, label: "Sofya", timeoutMs: request.timeoutMs },
    async (signal) => {
      const response = await context.fetcher(url, {
        method: request.method,
        headers,
        body: request.body ? JSON.stringify(request.body) : undefined,
        signal,
      });
      if (!response.ok) {
        throw await readSofyaError(response, request.phase ?? "execute", signal);
      }
      const payload = await readProviderJsonBody(response, {
        emptyBody: {},
        invalidJsonMessage: "Sofya returned malformed JSON",
      });
      return requiredResponseRecord(payload, "Sofya response");
    },
  );
}

async function readSofyaError(
  response: Response,
  phase: SofyaPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "Sofya", signal);
  const body = optionalRecord(payload);
  const message = readSofyaErrorMessage(body?.detail) ?? `Sofya request failed with HTTP ${response.status}`;
  // A rejected key while connecting is a form error, not a reconnect prompt.
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  // 402 also covers a key that reached a limit its owner set, which buying credits does not fix.
  if (response.status === 402 && optionalString(body?.error) === "insufficient_credits") {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}

/**
 * `detail` is a sentence, or for a rejected parameter a list of `{ loc, msg }` entries.
 */
function readSofyaErrorMessage(detail: unknown): string | undefined {
  const text = optionalString(detail);
  if (text) return text;
  const messages = looseArray(detail).flatMap((item) => {
    const entry = optionalRecord(item);
    const msg = optionalString(entry?.msg);
    if (!msg) return [];
    const field = looseArray(entry?.loc)
      .filter((part) => part !== "body")
      .join(".");
    return [field ? `${field}: ${msg}` : msg];
  });
  return messages.length > 0 ? messages.join("; ") : undefined;
}
