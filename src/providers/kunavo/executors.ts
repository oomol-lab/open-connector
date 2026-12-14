import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import {
  compactObject,
  optionalIntegerOrNull,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { arrayPayload, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "kunavo";
const providerName = "Kunavo API";

async function readKunavoError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const status = response.status;
  const message = optionalString(error?.message) ?? `${providerName} returned HTTP ${status}`;
  if (phase === "validate" && (status === 401 || status === 403)) return providerInputError(message);
  // A quota error may include the account balance and billing links. Keep those out of action results.
  if (status === 402)
    return new ProviderRequestError(status, "Check your Kunavo balance and the API key's monthly spending limit.");
  if (status === 404 && error?.type === "model_not_found") {
    return new ProviderRequestError(status, `${message} Use kunavo.list_chat_models to find current model IDs.`);
  }
  return new ProviderRequestError(status, message);
}

interface KunavoRequest {
  path: "/models" | "/chat/completions";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestKunavo(context: ApiKeyProviderContext, request: KunavoRequest): Promise<unknown> {
  return runProviderRequest(
    {
      label: providerName,
      signal: context.signal,
      // Non-streaming generation can take longer than the default catalog request.
      timeoutMs: request.body ? 300_000 : undefined,
    },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: "https://api.kunavo.com/v1",
        path: request.path,
        headers: { authorization: `Bearer ${context.apiKey}` },
        fetcher: context.fetcher,
        body: request.body,
        phase: request.phase,
        signal,
        readError: readKunavoError,
      }),
  );
}

async function listModels(context: ApiKeyProviderContext, phase: ProviderRequestPhase): Promise<unknown[]> {
  const catalog = objectPayload(await requestKunavo(context, { path: "/models", phase }), "Kunavo model catalog");
  return arrayPayload(catalog.data, "Kunavo model catalog data");
}

const handlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async list_chat_models(_input, context) {
    const models = await listModels(context, "execute");
    const data = [];
    for (const entry of models) {
      const model = objectPayload(entry, "Kunavo model");
      const metadata = optionalRecord(model.kunavo);
      if (metadata?.endpoint !== "chat") continue;
      const id = optionalString(model.id);
      if (!id) throw providerResponseError("Kunavo returned a chat model without an ID.");
      data.push(
        compactObject({
          id,
          name: optionalString(model.name),
          context_length: optionalIntegerOrNull(model.context_length ?? metadata.context_window),
          max_output_tokens: optionalIntegerOrNull(metadata.max_output_tokens),
          capabilities: optionalStringArray(metadata.capabilities),
        }),
      );
    }
    return { data };
  },
  async create_chat_completion(input, context) {
    if (input.stream !== undefined && input.stream !== false)
      throw providerInputError("Kunavo connector actions do not support streaming.");
    const result = objectPayload(
      await requestKunavo(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "Kunavo chat completion",
    );
    if (!optionalString(result.id)) throw providerResponseError("Kunavo returned a completion without an ID.");
    arrayPayload(result.choices, "Kunavo completion choices");
    return result;
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    await listModels({ apiKey: input.apiKey, fetcher, signal }, "validate");
    return { metadata: { validationEndpoint: "/models" } };
  },
};
