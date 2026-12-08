import { optionalRecord, optionalString } from "../../core/cast.ts";
import {
  ProviderRequestError,
  requiredResponseRecord,
  readProviderErrorBody,
  readProviderJsonBody,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
// Bound buffered JSON (including unexpected inline base64) before decoding it.
export const maximumBufferedMediaBytes: number = 8 * 1024 * 1024;

export async function readOmniResponse(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) {
    const payload = optionalRecord(await readProviderErrorBody(response, "Gemini Omni"));
    const error = optionalRecord(payload?.error);
    throw new ProviderRequestError(
      response.status,
      optionalString(error?.message) ??
        optionalString(payload?.message) ??
        `Gemini Omni request failed with HTTP ${response.status}`,
      withRetryAfterSeconds(response),
      response.status === 429
        ? "rate_limited"
        : response.status === 400 || response.status === 404 || response.status === 422
          ? "invalid_input"
          : "provider_error",
    );
  }
  return requiredResponseRecord(
    await readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "Invalid Gemini Omni response",
      maxBytes: 12 * 1024 * 1024,
    }),
    "Gemini Omni response",
  );
}
