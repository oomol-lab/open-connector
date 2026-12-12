import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError, providerInputError, runProviderRequest } from "../provider-runtime.ts";

const service = "airub";
const providerName = "airub API";
const apiBaseUrl = "https://api.airub.ru/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface AirubRequest {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestAirub(context: ApiKeyProviderContext, input: AirubRequest): Promise<unknown> {
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.body ? inferenceTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        fetcher: context.fetcher,
        headers: { authorization: `Bearer ${context.apiKey}` },
        signal,
        path: input.path,
        body: input.body,
        phase: input.phase,
        readError: readAirubError,
      }),
  );
}

/** airub reports failures as `{ error: { message, type, code } }`, where `code` repeats the HTTP status. */
async function readAirubError(response: Response, phase: ProviderRequestPhase): Promise<ProviderRequestError> {
  const text = await response.text();
  let payload: unknown = text;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    // Keep the raw text as the error detail.
  }
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message = optionalString(error?.message) ?? fallback.message;
  const invalidKey = response.status === 401 && error?.type === "invalid_api_key";
  if (invalidKey)
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  // A status alone does not distinguish key failures from per-key IP or model restrictions.
  return new ProviderRequestError(
    response.status === 401 || response.status === 403 ? response.status : fallback.status,
    message,
    payload,
    response.status === 401 || response.status === 403 ? "provider_error" : fallback.code,
  );
}

async function listModels(
  context: ApiKeyProviderContext,
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestAirub(context, { path: "/models", phase }), "airub model list");
  arrayPayload(result.data, "airub model list data");
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    return objectPayload(
      await requestAirub(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "airub chat completion",
    );
  },
});

export const credentialValidators: CredentialValidators = {
  // The model list needs a valid key (401 otherwise) and runs no inference.
  async apiKey(input, { fetcher, signal }) {
    await listModels({ apiKey: input.apiKey, fetcher, signal }, "validate");
    return { metadata: { validationEndpoint: "/models" } };
  },
};
