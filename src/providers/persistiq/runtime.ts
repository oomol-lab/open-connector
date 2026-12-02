import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
const persistiqBaseUrl: "https://api.persistiq.com/v1/" = "https://api.persistiq.com/v1/";
export async function requestPersistiq(
  method: string,
  path: string,
  data: Record<string, unknown>,
  apiKey: string,
  fetcher: typeof fetch,
): Promise<Record<string, unknown>> {
  return runProviderRequest({ label: "PersistIQ" }, async (signal) => {
    const url = new URL(path, persistiqBaseUrl);
    if (method === "GET") {
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    const response = await fetcher(url, {
      method,
      headers: {
        "accept": "application/json",
        "content-type": "application/json",
        "x-api-key": apiKey,
        "user-agent": providerUserAgent,
      },
      body: method === "GET" ? undefined : JSON.stringify(data),
      signal,
    });
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        `PersistIQ returned a non-JSON response (HTTP ${response.status})`,
        undefined,
        "provider_error",
      );
    }
    const result = requiredResponseRecord(payload, "PersistIQ response");
    if (!response.ok || result.status === "error") {
      const error = optionalRecord(result.error);
      const reason = optionalRawString(error?.reason) ?? optionalRawString(result.reason);
      const message = optionalRawString(error?.message) ?? optionalRawString(result.message);
      const errors = Array.isArray(result.errors)
        ? result.errors.map(optionalRawString).filter(Boolean).join("; ")
        : undefined;
      const detail = [reason, message, errors].filter(Boolean).join(": ");
      throw new ProviderRequestError(
        response.ok ? 502 : response.status,
        `PersistIQ: ${detail || `request failed (HTTP ${response.status})`}`,
        undefined,
        "provider_error",
      );
    }
    return result;
  });
}
