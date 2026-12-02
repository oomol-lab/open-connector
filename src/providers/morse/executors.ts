import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerInputError,
  readProviderErrorBody,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "morse";
const apiBaseUrl = "https://inference.trymorse.ai/v1";
const requestLabel = "Morse API";
const inferenceTimeoutMs = 300_000;

const proxyPaths = new Set(["/models", "/chat/completions", "/responses", "/messages"]);

// Morse wraps errors as { error: { message, type, code } }; surface the nested message.
async function readMorseError(
  response: Response,
  phase: ProviderRequestPhase | "proxy" = "proxy",
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const details = await readProviderErrorBody(response, requestLabel, signal);
  const error = createJsonRequestError(requestLabel, response.status, details, phase === "proxy" ? "execute" : phase);
  const nested = optionalRecord(optionalRecord(details)?.error);
  return new ProviderRequestError(
    phase === "validate" && response.status === 401 && optionalString(nested?.code) === "invalid_api_key"
      ? 400
      : response.status,
    optionalString(nested?.message) ?? error.message,
    details,
    response.status === 401 && optionalString(nested?.code) === "invalid_api_key"
      ? phase === "validate"
        ? "invalid_input"
        : "authorization_failed"
      : response.status === 401 || response.status === 403
        ? "provider_error"
        : error.code,
  );
}

function requestMorse(
  context: ApiKeyProviderContext,
  path: string,
  options: { body?: Record<string, unknown>; phase?: ProviderRequestPhase } = {},
): Promise<unknown> {
  return runProviderRequest(
    { label: requestLabel, signal: context.signal, timeoutMs: options.body ? inferenceTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName: requestLabel,
        baseUrl: apiBaseUrl,
        fetcher: context.fetcher,
        headers: { authorization: `Bearer ${context.apiKey}` },
        signal,
        path,
        body: options.body,
        phase: options.phase,
        readError: readMorseError,
      }),
  );
}

async function listModels(context: ApiKeyProviderContext): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestMorse(context, "/models"), "Morse model list");
  arrayPayload(result.data, "Morse model list data");
  return result;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) {
      throw providerInputError("stream=true is not supported by connector actions");
    }
    return objectPayload(
      await requestMorse(context, "/chat/completions", { body: { ...input, stream: false } }),
      "Morse chat completion",
    );
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  timeoutMs: inferenceTimeoutMs,
  allowedEndpoint: (endpoint) => proxyPaths.has(endpoint.split(/[?#]/, 1)[0]!),
  redirect: "manual",
  readError: readMorseError,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});

export const credentialValidators: CredentialValidators = {
  // /v1/models is public on Morse, so validate keys against GET /v1/key, which reads the calling key
  // (200 with the key's metadata, 401 for an invalid key) without running inference or costing anything.
  async apiKey(input, { fetcher, signal }) {
    objectPayload(
      await requestMorse({ apiKey: input.apiKey, fetcher, signal }, "/key", { phase: "validate" }),
      "Morse key validation",
    );
    return {
      profile: { displayName: "Morse API Key" },
      metadata: { validationEndpoint: "/key" },
    };
  },
};
