import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError, providerInputError, runProviderRequest } from "../provider-runtime.ts";

const service = "infer";
const providerName = "Infer API";
const apiBaseUrl = "https://infer.flow7.org/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface InferRequest {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestInfer(context: ApiKeyProviderContext, input: InferRequest): Promise<unknown> {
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
        readError: readInferError,
      }),
  );
}

/** Infer reports failures as `{ error: { code, message } }`. */
async function readInferError(response: Response, phase: ProviderRequestPhase): Promise<ProviderRequestError> {
  const text = await response.text();
  let payload: unknown = text;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    // Keep the raw text as the error detail.
  }
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(optionalRecord(optionalRecord(payload)?.error)?.message);
  return message ? new ProviderRequestError(fallback.status, message, payload) : fallback;
}

async function listModels(
  context: ApiKeyProviderContext,
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestInfer(context, { path: "/models", phase }), "Infer model list");
  arrayPayload(result.data, "Infer model list data");
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    return objectPayload(
      await requestInfer(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "Infer chat completion",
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
