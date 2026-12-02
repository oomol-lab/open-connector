import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { ProviderRequestError, providerUserAgent, runProviderRequest } from "../provider-runtime.ts";

export const apolloApiBaseUrl = "https://api.apollo.io";

type ApolloQueryValue = string | number | boolean | string[] | undefined;

export interface ApolloRequestInput {
  path: string;
  query?: Record<string, ApolloQueryValue>;
  method?: "GET" | "POST" | "PUT" | "PATCH";
  body?: Record<string, unknown>;
}

export async function requestApolloJson(context: ApiKeyProviderContext, input: ApolloRequestInput): Promise<unknown> {
  const url = new URL(input.path, apolloApiBaseUrl);
  for (const [key, value] of Object.entries(input.query ?? {})) {
    appendApolloQueryValue(url, key, value);
  }

  return runProviderRequest({ label: "Apollo", signal: context.signal }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "x-api-key": context.apiKey,
      "user-agent": providerUserAgent,
    });
    if (input.body !== undefined) headers.set("content-type", "application/json");
    const response = await context.fetcher(url.toString(), {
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

    if (!response.ok) throw createApolloError(response.status, payload);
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

export function createApolloError(status: number, payload: unknown): ProviderRequestError {
  const message = extractApolloErrorMessage(payload) ?? `Apollo request failed with ${status}`;
  const upstreamCode = optionalString(optionalRecord(optionalRecord(payload)?.error_details)?.code);
  const data = upstreamCode ? { upstreamCode } : undefined;

  if (status === 429) {
    return new ProviderRequestError(429, message, data, "rate_limited");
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
