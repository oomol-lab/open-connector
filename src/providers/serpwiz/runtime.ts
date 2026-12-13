import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ProviderActionHandlers, ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { compactObject, optionalBoolean, optionalNumber, optionalRecord, optionalString, requiredRecord } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { providerUserAgent, ProviderRequestError, requiredInputString } from "../provider-runtime.ts";

const service = "serpwiz";
const baseUrl = "https://api.serpwiz.com";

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
      throw new ProviderRequestError(400, "Provide q or place_id");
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

  let response: Response;
  let payload: unknown;
  try {
    response = await context.fetcher(url.toString(), {
      method: "GET",
      headers: { "accept": "application/json", "user-agent": providerUserAgent, "x-api-key": context.apiKey },
      signal: context.signal,
    });
    payload = await readJsonPayload(response);
  } catch (error) {
    if (error instanceof ProviderRequestError) {
      throw error;
    }
    throw new ProviderRequestError(
      502,
      error instanceof Error ? `SerpWiz request failed: ${error.message}` : "SerpWiz request failed",
    );
  }

  if (!response.ok) {
    throw createSerpwizError(response.status, payload, phase);
  }
  return requiredRecord(payload, "SerpWiz response", (message) => new ProviderRequestError(502, message));
}

async function readJsonPayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderRequestError(502, "SerpWiz returned invalid JSON");
  }
}

// SerpWiz errors look like {"error": {"status", "code", "message", "request_id"}}. Failed requests are not billed.
function createSerpwizError(status: number, payload: unknown, phase: SerpwizPhase): ProviderRequestError {
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message = optionalString(error?.message) ?? `SerpWiz request failed with ${status || 500}`;
  if ((status === 401 || status === 403) && phase === "validate") {
    return new ProviderRequestError(400, message, payload);
  }
  if (status === 402) {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  return new ProviderRequestError(status || 500, message, payload);
}

export const serpwizExecutors: ProviderExecutors = defineApiKeyProviderExecutors(service, serpwizActionHandlers);
