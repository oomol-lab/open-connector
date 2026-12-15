import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError, providerInputError, runProviderRequest } from "../provider-runtime.ts";

const service = "ruapi";
const providerName = "RuAPI API";
const apiBaseUrl = "https://www.ruapi.ai/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface RuAPIRequest {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestRuAPI(context: ApiKeyProviderContext, input: RuAPIRequest): Promise<unknown> {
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
        readError: (response, phase) => readRuAPIError(response, phase, input.path),
      }),
  );
}

/** RuAPI reports failures as `{ error: { message, type, code } }`, without a dedicated code for a rejected key. */
async function readRuAPIError(
  response: Response,
  phase: ProviderRequestPhase,
  path: RuAPIRequest["path"],
): Promise<ProviderRequestError> {
  const text = await response.text();
  let payload: unknown = text;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    // Keep the raw text as the error detail.
  }
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(optionalRecord(optionalRecord(payload)?.error)?.message) ?? fallback.message;
  // RuAPI answers the model list itself, so a 401 there always means the key was rejected.
  if (response.status === 401 && path === "/models")
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  // Elsewhere a 401 or 403 can also come from the model's upstream provider.
  if (response.status === 401 || response.status === 403)
    return new ProviderRequestError(response.status, message, payload, "provider_error");
  return new ProviderRequestError(fallback.status, message, payload, fallback.code);
}

async function listModels(
  context: ApiKeyProviderContext,
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestRuAPI(context, { path: "/models", phase }), "RuAPI model list");
  arrayPayload(result.data, "RuAPI model list data");
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    return objectPayload(
      await requestRuAPI(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "RuAPI chat completion",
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
