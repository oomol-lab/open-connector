import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, objectPayload, createJsonRequestError, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerInputError,
  readProviderErrorBody,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "straitly";
const apiBaseUrl = "https://api.straitly.ai/v1";
const requestLabel = "Straitly API";
const inferenceTimeoutMs = 300_000;

const proxyPaths = new Set(["/models", "/chat/completions", "/responses", "/messages"]);

async function readStraitlyError(
  response: Response,
  phase: ProviderRequestPhase | "proxy" = "proxy",
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const details = await readProviderErrorBody(response, requestLabel, signal);
  const error = createJsonRequestError(requestLabel, response.status, details, phase === "proxy" ? "execute" : phase);
  const nested = optionalRecord(optionalRecord(details)?.error);
  const reason = response.headers.get("X-Straitly-Error-Code");
  const invalidKey = response.status === 401 && (reason === "invalid_api_key" || reason === "key_revoked");
  const exhausted =
    (response.status === 429 && reason === "budget_exhausted") ||
    (response.status === 402 && (reason === "insufficient_credits" || reason === "quota_exceeded"));
  return new ProviderRequestError(
    invalidKey && phase === "validate"
      ? 400
      : response.status === 401 || response.status === 403
        ? response.status
        : phase === "proxy"
          ? response.status
          : error.status,
    optionalString(nested?.message) ?? error.message,
    details,
    exhausted
      ? "insufficient_credit"
      : invalidKey
        ? phase === "validate"
          ? "invalid_input"
          : "authorization_failed"
        : response.status === 401 || response.status === 403
          ? "provider_error"
          : error.code,
  );
}

function requestStraitly(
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
        readError: readStraitlyError,
      }),
  );
}

async function listModels(context: ApiKeyProviderContext): Promise<Record<string, unknown>> {
  const result = objectPayload(await requestStraitly(context, "/models"), "Straitly model list");
  arrayPayload(result.data, "Straitly model list data");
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
      await requestStraitly(context, "/chat/completions", { body: { ...input, stream: false } }),
      "Straitly chat completion",
    );
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  timeoutMs: inferenceTimeoutMs,
  allowedEndpoint: (endpoint) => proxyPaths.has(endpoint.split(/[?#]/, 1)[0]!),
  redirect: "manual",
  readError: readStraitlyError,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
});

export const credentialValidators: CredentialValidators = {
  // /v1/models is public on Straitly, so validate keys against Straitly's /v1/key metadata endpoint
  // (returns 200 with key metadata for a valid key and 401 for an invalid key without running inference;
  // not yet listed on the public /docs/endpoints page).
  async apiKey(input, { fetcher, signal }) {
    objectPayload(
      await requestStraitly({ apiKey: input.apiKey, fetcher, signal }, "/key", { phase: "validate" }),
      "Straitly key validation",
    );
    return {
      profile: { displayName: "Straitly API Key" },
      metadata: { validationEndpoint: "/key" },
    };
  },
};
