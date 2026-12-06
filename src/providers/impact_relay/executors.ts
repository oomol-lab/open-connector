import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { ProviderRequestError, providerInputError, runProviderRequest } from "../provider-runtime.ts";

const service = "impact_relay";
const providerName = "Impact Relay API";
const apiBaseUrl = "https://api.impact-relay.com/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface ImpactRelayRequest {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestImpactRelay(context: ApiKeyProviderContext, input: ImpactRelayRequest): Promise<unknown> {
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
        readError: readImpactRelayError,
      }),
  );
}

/** Impact Relay reports failures as `{ error: { code, message, type } }`. */
async function readImpactRelayError(response: Response, phase: ProviderRequestPhase): Promise<ProviderRequestError> {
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
  const result = objectPayload(
    await requestImpactRelay(context, { path: "/models", phase }),
    "Impact Relay model list",
  );
  arrayPayload(result.data, "Impact Relay model list data");
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    return objectPayload(
      await requestImpactRelay(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "Impact Relay chat completion",
    );
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    await listModels({ apiKey: input.apiKey, fetcher, signal }, "validate");
    return { metadata: { validationEndpoint: "/models" } };
  },
};
