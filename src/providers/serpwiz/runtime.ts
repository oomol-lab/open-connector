import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ProviderActionHandlers, ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { compactObject, optionalBoolean, optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  providerInputError,
  providerUserAgent,
  ProviderRequestError,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "serpwiz";
const baseUrl = "https://api.serpwiz.com";
// SerpWiz asks clients to allow at least 60 seconds for a live search.
const requestTimeoutMs = 90_000;

type SerpwizPhase = "validate" | "execute";
type QueryValue = string | number | boolean | undefined;
type SerpwizActionHandler = ProviderRuntimeHandler<ApiKeyProviderContext>;

const serpwizActionHandlers: ProviderActionHandlers<"serpwiz", SerpwizActionHandler> = {
  async google_search(input, context) {
    return requestSerpwiz(
      "/v1/google/search",
      compactObject({
        q: requiredInputString(input.q, "q"),
        gl: optionalString(input.gl),
        hl: optionalString(input.hl),
        page: optionalNumber(input.page),
        tbs: optionalString(input.tbs),
      }),
      context,
      "execute",
    );
  },
  async google_maps_search(input, context) {
    const q = optionalString(input.q);
    const placeId = optionalString(input.place_id);
    if (!q && !placeId) {
      throw providerInputError("Provide q or place_id");
    }
    return requestSerpwiz(
      "/v1/google/maps",
      compactObject({
        q,
        place_id: placeId,
        num: optionalNumber(input.num),
        location: optionalString(input.location),
        gl: optionalString(input.gl),
        hl: optionalString(input.hl),
        lat: optionalNumber(input.lat),
        lng: optionalNumber(input.lng),
        radius_km: optionalNumber(input.radius_km),
        place_details: optionalBoolean(input.place_details),
        reviews: optionalBoolean(input.reviews),
        max_reviews: optionalNumber(input.max_reviews),
        popular_times: optionalBoolean(input.popular_times),
      }),
      context,
      "execute",
    );
  },
  async get_account(_input, context) {
    return requestSerpwiz("/v1/account", {}, context, "execute");
  },
};

export async function validateSerpwizCredential(
  apiKey: string,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const account = await requestSerpwiz("/v1/account", {}, { apiKey, fetcher, signal }, "validate");
  const email = optionalString(optionalRecord(account.account)?.email);
  return {
    profile: { accountId: email ?? "api_key", displayName: email ?? "SerpWiz API Key" },
    metadata: { validationEndpoint: "/v1/account" },
  };
}

async function requestSerpwiz(
  path: string,
  query: Record<string, QueryValue>,
  context: ApiKeyProviderContext,
  phase: SerpwizPhase,
): Promise<Record<string, unknown>> {
  const url = new URL(path, baseUrl);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }

  return runProviderRequest(
    { label: "SerpWiz", signal: context.signal, timeoutMs: requestTimeoutMs },
    async (signal) => {
      const response = await context.fetcher(url.toString(), {
        method: "GET",
        headers: { "accept": "application/json", "user-agent": providerUserAgent, "x-api-key": context.apiKey },
        signal,
      });
      if (!response.ok) {
        const payload = await readProviderErrorBody(response, "SerpWiz", signal);
        throw createSerpwizError(response, payload, phase);
      }
      const payload = await readProviderJsonBody(response, {
        emptyBody: null,
        invalidJsonMessage: "SerpWiz returned invalid JSON",
      });
      return requiredResponseRecord(payload, "SerpWiz response");
    },
  );
}

// SerpWiz errors look like {"error": {"status", "code", "message", "request_id"}}. Failed requests are not billed.
function createSerpwizError(response: Response, payload: unknown, phase: SerpwizPhase): ProviderRequestError {
  const status = response.status || 500;
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message =
    optionalString(error?.message) ??
    (typeof payload === "string" && payload.trim() ? payload.trim() : `SerpWiz request failed with ${status}`);
  const details = withRetryAfterSeconds(response, payload);
  if (status === 401 && error?.code === "unauthorized") {
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      details,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  }
  if (status === 401 || status === 403) {
    return new ProviderRequestError(status, message, details, "provider_error");
  }
  if (status === 402) {
    return new ProviderRequestError(402, message, details, "insufficient_credit");
  }
  return new ProviderRequestError(status, message, details);
}

export const serpwizExecutors: ProviderExecutors = defineApiKeyProviderExecutors(service, serpwizActionHandlers);
