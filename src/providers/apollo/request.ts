import { optionalRecord, optionalString } from "../../core/cast.ts";
import { ProviderRequestError, providerUserAgent, runProviderRequest } from "../provider-runtime.ts";

export const apolloApiBaseUrl = "https://api.apollo.io";
export type ApolloQueryValue = string | number | boolean | string[] | undefined;
type ApolloRequestPhase = "validate" | "execute";

interface ApolloRequestInput {
  apiKey: string;
  path: string;
  query?: Record<string, ApolloQueryValue>;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  fetcher: typeof fetch;
  phase: ApolloRequestPhase;
  signal?: AbortSignal;
}

export async function requestApolloJson(input: ApolloRequestInput): Promise<unknown> {
  const url = new URL(input.path, apolloApiBaseUrl);
  for (const [key, value] of Object.entries(input.query ?? {})) {
    appendApolloQueryValue(url, key, value);
  }
  return runProviderRequest({ label: "Apollo", signal: input.signal }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "x-api-key": input.apiKey,
      "user-agent": providerUserAgent,
    });
    if (input.body !== undefined) headers.set("content-type", "application/json");
    const response = await input.fetcher(url.toString(), {
      method: input.method ?? "GET",
      headers,
      signal,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    });
    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }
    if (!response.ok) throw createApolloError(response.status, payload, input.phase);
    return payload;
  });
}

function appendApolloQueryValue(url: URL, key: string, value: ApolloQueryValue) {
  if (value === undefined) {
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      if (item === "") {
        continue;
      }
      url.searchParams.append(key, item);
    }
    return;
  }

  url.searchParams.set(key, String(value));
}

export function createApolloError(status: number, payload: unknown, phase: ApolloRequestPhase): ProviderRequestError {
  const message = extractApolloErrorMessage(payload) ?? `Apollo request failed with ${status}`;

  const upstreamCode = optionalString(optionalRecord(optionalRecord(payload)?.error_details)?.code);
  const data = upstreamCode ? { upstreamCode } : undefined;

  if (status === 429) {
    return new ProviderRequestError(429, message, data, "rate_limited");
  }

  if (phase === "validate" && (status === 401 || status === 403)) {
    return new ProviderRequestError(400, message, data, "invalid_input");
  }

  return new ProviderRequestError(
    status || 500,
    message,
    data,
    status === 401 || status === 403 ? "provider_error" : undefined,
  );
}

function extractApolloErrorMessage(payload: unknown) {
  if (typeof payload === "string" && payload.trim() !== "") {
    return payload;
  }

  const record = optionalRecord(payload);
  if (!record) {
    return undefined;
  }

  const detailMessage = optionalString(optionalRecord(record.error_details)?.message);
  if (detailMessage) return detailMessage;

  const error = optionalString(record.error);
  if (error) {
    return error;
  }

  const message = optionalString(record.message);
  if (message) {
    return message;
  }

  const errors = Array.isArray(record.errors) ? record.errors : undefined;
  const firstError = errors?.[0];
  if (typeof firstError === "string" && firstError.trim() !== "") {
    return firstError;
  }

  const firstErrorObject = optionalRecord(firstError);
  return optionalString(firstErrorObject?.message);
}
