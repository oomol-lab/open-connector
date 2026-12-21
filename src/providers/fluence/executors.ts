import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  readProviderErrorBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "fluence";
const providerName = "Fluence API";
const apiBaseUrl = "https://api.fluence.cloud/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface FluenceRequest {
  idempotencyKey?: string;
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestFluence(context: ApiKeyProviderContext, input: FluenceRequest): Promise<unknown> {
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.body ? inferenceTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        // Both endpoints are fixed. A redirect must never replay chat input to another origin.
        fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
        headers: input.idempotencyKey
          ? {
              "authorization": `Bearer ${context.apiKey}`,
              "Idempotency-Key": Array.from(new TextEncoder().encode(input.idempotencyKey), (byte) =>
                String.fromCharCode(byte),
              ).join(""),
            }
          : { authorization: `Bearer ${context.apiKey}` },
        signal,
        path: input.path,
        body: input.body,
        phase: input.phase,
        readError: readFluenceError,
      }),
  );
}

/** Fluence reports failures as `{ error: { message, type, code } }`. */
async function readFluenceError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(optionalRecord(optionalRecord(payload)?.error)?.message) ?? fallback.message;
  // Fluence answers HTTP 401 for a rejected key.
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
  const result = objectPayload(await requestFluence(context, { path: "/models", phase }), "Fluence model list");
  arrayPayload(result.data, "Fluence model list data");
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    const { idempotencyKey, ...body } = input;
    const key = optionalString(idempotencyKey);
    if (idempotencyKey !== undefined && (!key || [...key].some((c) => c < " " || c === "\x7f")))
      throw providerInputError("Invalid idempotencyKey");
    return objectPayload(
      await requestFluence(context, {
        path: "/chat/completions",
        idempotencyKey: key,
        body: { ...body, stream: false },
      }),
      "Fluence chat completion",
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
