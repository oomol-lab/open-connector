import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "hopscotch";
const providerName = "Hopscotch API";
const apiBaseUrl = "https://api.hopscotchlabs.ai/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface HopscotchRequest {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestHopscotch(context: ApiKeyProviderContext, input: HopscotchRequest): Promise<unknown> {
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.body ? inferenceTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        // Both endpoints are fixed. A redirect must never replay chat input to another origin.
        fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
        headers: { authorization: `Bearer ${context.apiKey}` },
        signal,
        path: input.path,
        body: input.body,
        phase: input.phase,
        readError: readHopscotchError,
      }),
  );
}

/** Hopscotch reports failures as `{ error: { message, type, code } }`. */
async function readHopscotchError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(optionalRecord(optionalRecord(payload)?.error)?.message) ?? fallback.message;
  // Hopscotch answers HTTP 401 for a rejected key.
  if (response.status === 401)
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  // A 403 is not treated as a rejected key.
  if (response.status === 403) return new ProviderRequestError(403, message, payload, "provider_error");
  return new ProviderRequestError(fallback.status, message, withRetryAfterSeconds(response, payload), fallback.code);
}

async function listModels(
  context: ApiKeyProviderContext,
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestHopscotch(context, { path: "/models", phase }), "Hopscotch model list");
  const data = arrayPayload(result.data, "Hopscotch model list data");
  if (!data.every((item) => Boolean(optionalString(optionalRecord(item)?.id)))) {
    throw providerResponseError("Hopscotch model list contains an invalid model entry");
  }
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    const result = objectPayload(
      await requestHopscotch(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "Hopscotch chat completion",
    );
    if (!optionalString(result.id) || !Array.isArray(result.choices)) {
      throw providerResponseError("Hopscotch chat completion response is missing required id or choices");
    }
    return result;
  },
});

export const credentialValidators: CredentialValidators = {
  // The model list needs a valid key (401 otherwise) and runs no inference.
  async apiKey(input, { fetcher, signal }) {
    await listModels({ apiKey: input.apiKey, fetcher, signal }, "validate");
    return { metadata: { validationEndpoint: "/models" } };
  },
};
