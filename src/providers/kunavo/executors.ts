import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import {
  compactObject,
  optionalIntegerOrNull,
  optionalRecord,
  optionalString,
  optionalStringArray,
  requiredArray,
} from "../../core/cast.ts";
import { requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "kunavo";
const providerName = "Kunavo API";

async function readKunavoError(
  path: KunavoRequest["path"],
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const status = response.status;
  // Upstream messages and details can include input, wallet figures or billing URLs.
  if (status === 401 || status === 403) {
    const message = status === 401 ? "Check your Kunavo API key." : "Check the IP allowlist for your Kunavo API key.";
    return phase === "validate" ? providerInputError(message) : new ProviderRequestError(status, message);
  }
  if (status === 402) {
    return new ProviderRequestError(
      status,
      "Check your Kunavo balance and the spending limits for your key, group and account.",
    );
  }
  // The chat route also uses not_found_error for unknown or paused model IDs.
  const code = optionalString(error?.code) ?? error?.type;
  if (status === 404 && path === "/chat/completions" && (code === "model_not_found" || code === "not_found_error")) {
    return new ProviderRequestError(
      status,
      "Model unavailable. Use kunavo.list_chat_models to find current model IDs.",
    );
  }
  return new ProviderRequestError(status, `${providerName} returned HTTP ${status}`, withRetryAfterSeconds(response));
}

interface KunavoRequest {
  path: "/balance" | "/models" | "/chat/completions";
  body?: Record<string, unknown>;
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
        // All endpoints are fixed. A redirect must never replay chat input to a second origin.
        fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
        body: request.body,
        phase: request.path === "/balance" ? "validate" : "execute",
        signal,
        readError: (response, phase, signal) => readKunavoError(request.path, response, phase, signal),
      }),
  );
}

const handlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async list_chat_models(_input, context) {
    const catalog = requiredResponseRecord(await requestKunavo(context, { path: "/models" }), "Kunavo model catalog");
    const models = requiredArray(catalog.data, "Kunavo model catalog data", providerResponseError);
    const data = [];
    for (const entry of models) {
      const model = requiredResponseRecord(entry, "Kunavo model");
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
    const result = requiredResponseRecord(
      await requestKunavo(context, { path: "/chat/completions", body: { ...input, stream: false } }),
      "Kunavo chat completion",
    );
    if (!optionalString(result.id)) throw providerResponseError("Kunavo returned a completion without an ID.");
    requiredArray(result.choices, "Kunavo completion choices", providerResponseError);
    return result;
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    // The read-only balance endpoint remains available to valid keys at their spend limit.
    const result = await requestKunavo({ apiKey: input.apiKey, fetcher, signal }, { path: "/balance" });
    const key = optionalRecord(optionalRecord(result)?.api_key);
    const accountId = optionalString(key?.id);
    if (!accountId) throw providerResponseError("Kunavo did not return an API key ID.");
    return { profile: { accountId, displayName: optionalString(key?.name) } };
  },
};
