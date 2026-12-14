import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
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

export const sofyaApiBaseUrl = "https://sofya.co";

const validationPath = "/v1/billing/balance";
// Sofya ends every call within 60 seconds and asks clients to wait at least 90, so a call it is
// still finishing (and will charge for) is not cut off on this side.
export const sofyaRequestTimeoutMs = 90_000;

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
      timeoutMs: sofyaRequestTimeoutMs,
      body: {
        query: requiredInputString(input.query, "query"),
        search_depth: optionalString(input.search_depth),
        max_results: optionalInteger(input.max_results),
        include_answer: optionalBoolean(input.include_answer),
        include_domains: optionalStringArray(input.include_domains),
        exclude_domains: optionalStringArray(input.exclude_domains),
        topic: optionalString(input.topic),
        freshness: optionalString(input.freshness),
      },
    });
  },
  async fetch(input, context) {
    return requestSofya(context, {
      method: "POST",
      path: "/v1/fetch",
      timeoutMs: sofyaRequestTimeoutMs,
      body: {
        urls: input.urls,
        include_raw_html: optionalBoolean(input.include_raw_html),
      },
    });
  },
  async extract(input, context) {
    return requestSofya(context, {
      method: "POST",
      path: "/v1/extract",
      timeoutMs: sofyaRequestTimeoutMs,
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
      timeoutMs: sofyaRequestTimeoutMs,
      body: {
        query: requiredInputString(input.query, "query"),
        topic: optionalString(input.topic),
        freshness: optionalString(input.freshness),
        max_sources: optionalInteger(input.max_sources),
      },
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
  if (response.status === 401 && body?.error === "unauthorized") {
    if (phase === "execute") return new ProviderRequestError(401, message, payload, "authorization_failed");
    return providerInputError(message);
  }
  if (response.status === 401 || response.status === 403)
    return new ProviderRequestError(response.status, message, payload, "provider_error");
  if (response.status === 402) {
    // 402 also covers a key that reached a spending limit its owner set. Buying credits does not
    // lift that, so it is reported as the key's own limit, not as an empty balance.
    const code = optionalString(body?.error) === "key_cap_reached" ? "rate_limited" : "insufficient_credit";
    return new ProviderRequestError(402, message, payload, code);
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
