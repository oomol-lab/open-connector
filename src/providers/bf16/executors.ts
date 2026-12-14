import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerInputError,
  readProviderErrorBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "bf16";
const providerName = "bf16.ai API";
const apiBaseUrl = "https://api.bf16.ai/v1";
// Reasoning model completions may exceed the shared default request timeout.
const inferenceTimeoutMs = 300_000;

interface Bf16Request {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function normalizeApiKey(apiKey: string, phase: ProviderRequestPhase): string {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw phase === "validate"
      ? providerInputError("bf16.ai API key is required.")
      : new ProviderRequestError(401, "Configure bf16 API key credentials first.", undefined, "authorization_failed");
  }
  return trimmed;
}

function requestBf16(context: ApiKeyProviderContext, input: Bf16Request): Promise<unknown> {
  const phase = input.phase ?? "execute";
  const apiKey = normalizeApiKey(context.apiKey, phase);
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.body ? inferenceTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        fetcher: context.fetcher,
        headers: { authorization: `Bearer ${apiKey}` },
        signal,
        path: input.path,
        body: input.body,
        phase,
        readError: readBf16Error,
      }),
  );
}

/** bf16.ai reports failures as `{ error: { message, type, param, code } }`. */
async function readBf16Error(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const details = withRetryAfterSeconds(response, payload);
  const fallback = createJsonRequestError(providerName, response.status, details, phase);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message = optionalString(error?.message) ?? fallback.message;
  const errorCode = optionalString(error?.code);
  const invalidKey =
    response.status === 401 &&
    (errorCode === "invalid_api_key" ||
      errorCode === "missing_api_key" ||
      (error?.type === "authentication_error" && errorCode === undefined));
  if (invalidKey) {
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      details,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  }
  // A status alone does not distinguish key failures from account, model, or gateway restrictions.
  return new ProviderRequestError(
    response.status === 401 || response.status === 403 ? response.status : fallback.status,
    message,
    details,
    response.status === 401 || response.status === 403 ? "provider_error" : fallback.code,
  );
}

async function listModels(
  context: ApiKeyProviderContext,
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestBf16(context, { path: "/models", phase }), "bf16.ai model list");
  arrayPayload(result.data, "bf16.ai model list data");
  return result;
}

const handlers: ProviderActionHandlers<"bf16", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  list_models(_input, context) {
    return listModels(context);
  },
  async create_chat_completion(input, context) {
    if (input.stream === true) throw providerInputError("stream=true is not supported by connector actions");
    return objectPayload(
      await requestBf16(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "bf16.ai chat completion",
    );
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  timeoutMs: inferenceTimeoutMs,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  customizeRequest({ credential, headers }) {
    if (credential?.authType === "api_key") {
      headers.set("authorization", `Bearer ${normalizeApiKey(credential.apiKey, "execute")}`);
    }
  },
  readError: (response) => readBf16Error(response, "execute"),
});

export const credentialValidators: CredentialValidators = {
  // With a Bearer header, /models validates the key (401 otherwise) without running inference.
  async apiKey(input, { fetcher, signal }) {
    await listModels({ apiKey: input.apiKey, fetcher, signal }, "validate");
    return { metadata: { validationEndpoint: "/models" } };
  },
};
