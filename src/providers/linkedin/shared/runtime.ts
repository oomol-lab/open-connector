import { optionalRecord, optionalString } from "../../../core/cast.ts";
import { ProviderRequestError, providerUserAgent } from "../../provider-runtime.ts";
export const linkedinApiVersion = "202605";
export function buildLinkedinRestHeaders(
  accessToken: string,
  headers: Record<string, string> = {},
): Record<string, string> {
  return {
    "accept": "application/json",
    "authorization": `Bearer ${accessToken}`,
    "content-type": "application/json",
    "linkedin-version": linkedinApiVersion,
    "user-agent": providerUserAgent,
    "x-restli-protocol-version": "2.0.0",
    ...headers,
  };
}

export async function readLinkedinResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

export function createLinkedinError(status: number, payload: unknown): ProviderRequestError {
  const record = optionalRecord(payload);
  const message =
    optionalString(record?.message) ??
    optionalString(record?.error_description) ??
    optionalString(record?.error) ??
    "LinkedIn API request failed";

  if (status === 401) {
    return new ProviderRequestError(401, message, payload, "provider_error");
  }
  if (status === 403) {
    return new ProviderRequestError(403, message, payload, "provider_error");
  }
  if (status === 429) {
    return new ProviderRequestError(429, message, payload);
  }
  if (status >= 400 && status < 500) {
    return new ProviderRequestError(status, message, payload);
  }
  return new ProviderRequestError(status >= 500 ? status : 502, message, payload);
}
