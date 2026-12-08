import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerInputError,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  readProviderTextBody,
  readProviderErrorBody,
} from "../provider-runtime.ts";

const apiBaseUrl = "https://geo-api.geoeval.com";
const handlers: Record<string, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async create_query(input, context) {
    const query = requiredInputString(input.query, "query").trim();
    if (!query || Array.from(query).length > 2000) throw providerInputError("query must contain 1 to 2000 characters");
    const callbackUrl =
      input.callback_url === undefined ? undefined : requiredInputString(input.callback_url, "callback_url");
    const idempotencyKey =
      input.idempotency_key === undefined ? undefined : requiredInputString(input.idempotency_key, "idempotency_key");
    if (callbackUrl !== undefined) {
      let url: URL;
      try {
        url = new URL(callbackUrl);
      } catch {
        throw providerInputError("callback_url must be a valid HTTPS URL");
      }
      if (url.protocol !== "https:" || Buffer.byteLength(callbackUrl) > 2048)
        throw providerInputError("callback_url must use HTTPS and be at most 2048 bytes");
    }
    if (idempotencyKey !== undefined && (!idempotencyKey || Buffer.byteLength(idempotencyKey) > 200))
      throw providerInputError("idempotency_key must contain 1 to 200 bytes");
    return request(context, "/v1/queries", {
      body: { query, targets: input.targets, callback_url: callbackUrl },
      idempotencyKey,
    });
  },
  get_query(input, context) {
    return request(context, `/v1/queries/${encodePathSegment(requiredInputString(input.query_id, "query_id"))}`);
  },
};
for (const [action, route] of Object.entries({
  list_queries: "/v1/queries",
  list_targets: "/v1/targets",
  get_me: "/v1/me",
  get_account: "/v1/account",
  get_credits: "/v1/credits",
  list_credit_transactions: "/v1/credits/transactions",
})) {
  handlers[action] = (input, context) => {
    const query = new URLSearchParams();
    for (const field of ["limit", "before"]) if (input[field] !== undefined) query.set(field, String(input[field]));
    return request(context, `${route}${query.size ? `?${query}` : ""}`);
  };
}
export const executors: ProviderExecutors = defineApiKeyProviderExecutors("geoeval", handlers, {
  skipDnsValidation: true,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "geoeval",
  baseUrl: apiBaseUrl,
  auth: { type: "bearer" },
  defaultHeaders: { "accept": "application/json", "user-agent": providerUserAgent },
  skipDnsValidation: true,
  readError: (response) => readGeoEvalError(response),
});
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const response = await request({ apiKey: input.apiKey, fetcher, signal }, "/v1/me", { validating: true });
    const user = requiredResponseRecord(response.user, "GeoEval user");
    const id = optionalString(user.id);
    if (!id) throw providerResponseError("GeoEval user.id is required");
    return {
      profile: {
        accountId: id,
        displayName: optionalString(user.name)?.trim() || optionalString(user.email) || "GeoEval Account",
      },
      metadata: { userId: id, validationEndpoint: "/v1/me" },
    };
  },
};
interface RequestOptions {
  body?: Record<string, unknown>;
  idempotencyKey?: string;
  validating?: boolean;
}
function request(
  context: ApiKeyProviderContext,
  route: string,
  options: RequestOptions = {},
): Promise<Record<string, unknown>> {
  return runProviderRequest({ label: "GeoEval", signal: context.signal }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    });
    if (options.body) headers.set("content-type", "application/json");
    if (options.idempotencyKey !== undefined) {
      try {
        headers.set("Idempotency-Key", options.idempotencyKey);
      } catch {
        throw providerInputError("idempotency_key must be a valid HTTP header value");
      }
    }
    const response = await context.fetcher(new URL(route, apiBaseUrl), {
      method: options.body ? "POST" : "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal,
    });
    if (!response.ok) throw await readGeoEvalError(response, options.validating, signal);
    const text = await readProviderTextBody(response, "GeoEval", undefined, signal);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ProviderRequestError(
        502,
        `GeoEval returned non-JSON response (HTTP ${response.status})`,
        undefined,
        "provider_error",
      );
    }
    return requiredResponseRecord(payload, "GeoEval response");
  });
}

async function readGeoEvalError(
  response: Response,
  validating = false,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "GeoEval", signal);
  const error = optionalRecord(payload);
  const code = optionalString(error?.code);
  const message = `GeoEval${code ? ` ${code}` : ""}: ${optionalString(error?.message) ?? `HTTP ${response.status}`}`;
  const credentialError = response.status === 401 && code === "unauthorized";
  return new ProviderRequestError(
    credentialError && validating ? 400 : response.status,
    message,
    undefined,
    credentialError
      ? validating
        ? "invalid_input"
        : "authorization_failed"
      : response.status === 400 && code === "invalid_request"
        ? "invalid_input"
        : response.status === 429
          ? "rate_limited"
          : "provider_error",
  );
}
