import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { compactObject, optionalRecord, optionalString, requiredString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  withRetryAfterSeconds,
  providerInputError,
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorTextBody,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "anthropic";
const anthropicApiBaseUrl = "https://api.anthropic.com";
const anthropicApiVersion = "2023-06-01";
// Message generation can run well past the shared 30s default.
const anthropicInferenceTimeoutMs = 300_000;

type AnthropicActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

const anthropicActionHandlers: ProviderActionHandlers<"anthropic", AnthropicActionHandler> = {
  list_models(input, context) {
    return anthropicListModels(input, context);
  },
  get_model(input, context) {
    return anthropicGetModel(input, context);
  },
  create_message(input, context) {
    return anthropicCreateMessage(input, context);
  },
  count_message_tokens(input, context) {
    return anthropicCountMessageTokens(input, context);
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, anthropicActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: anthropicApiBaseUrl,
  auth: { type: "api_key_header", name: "x-api-key" },
  customizeRequest({ headers }) {
    headers.set("anthropic-version", anthropicApiVersion);
  },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = (await anthropicRequest(
      input.apiKey,
      {
        path: "/v1/models",
        mode: "validate",
      },
      fetcher,
      signal,
    )) as {
      data?: Array<{ id?: unknown }>;
    };

    return {
      profile: {
        displayName: "Anthropic API Key",
      },
      metadata: {
        validationEndpoint: "/v1/models",
        availableModels: (payload.data ?? [])
          .map((model) => model.id)
          .filter((model): model is string => typeof model === "string"),
      },
    };
  },
};

async function anthropicListModels(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  const searchParams = new URLSearchParams();
  for (const key of ["before_id", "after_id", "limit"]) {
    const value = input[key];
    if (value !== undefined) {
      searchParams.set(key, String(value));
    }
  }

  const query = searchParams.toString();
  return anthropicRequest(
    context.apiKey,
    {
      path: query ? `/v1/models?${query}` : "/v1/models",
    },
    context.fetcher,
    context.signal,
  );
}

async function anthropicGetModel(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  return anthropicRequest(
    context.apiKey,
    {
      path: `/v1/models/${encodeURIComponent(requiredString(input.model_id, "model_id", providerInputError))}`,
    },
    context.fetcher,
    context.signal,
  );
}

async function anthropicCreateMessage(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  assertStreamingDisabled(input);
  return anthropicRequest(
    context.apiKey,
    {
      method: "POST",
      path: "/v1/messages",
      body: compactObject(input),
      timeoutMs: anthropicInferenceTimeoutMs,
    },
    context.fetcher,
    context.signal,
  );
}

async function anthropicCountMessageTokens(input: Record<string, unknown>, context: ApiKeyProviderContext) {
  return anthropicRequest(
    context.apiKey,
    {
      method: "POST",
      path: "/v1/messages/count_tokens",
      body: compactObject(input),
    },
    context.fetcher,
    context.signal,
  );
}

async function anthropicRequest(
  apiKey: string,
  request: {
    method?: "GET" | "POST";
    path: string;
    body?: Record<string, unknown>;
    mode?: "validate" | "execute";
    timeoutMs?: number;
  },
  fetcher: typeof fetch,
  signal?: AbortSignal,
) {
  return runProviderRequest({ label: "Anthropic", signal, timeoutMs: request.timeoutMs }, async (requestSignal) => {
    const response = await fetcher(`${anthropicApiBaseUrl}${request.path}`, {
      method: request.method ?? "GET",
      headers: anthropicHeaders(apiKey),
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal: requestSignal,
    });

    await assertAnthropicResponse(response, request.mode ?? "execute", requestSignal);
    try {
      return await response.json();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new ProviderRequestError(502, "anthropic returned malformed JSON");
    }
  });
}

function anthropicHeaders(apiKey: string) {
  return {
    "anthropic-version": anthropicApiVersion,
    "content-type": "application/json",
    "user-agent": providerUserAgent,
    "x-api-key": apiKey,
  };
}

function assertStreamingDisabled(input: Record<string, unknown>) {
  if (input.stream === true) {
    throw new ProviderRequestError(400, "stream=true is not supported by connector actions");
  }
}

async function assertAnthropicResponse(response: Response, mode: "validate" | "execute", signal: AbortSignal) {
  if (response.ok) {
    return;
  }

  const error = await readAnthropicError(response, signal);

  if (response.status === 429) {
    throw new ProviderRequestError(429, error.message, withRetryAfterSeconds(response));
  }
  if (mode === "validate" && (response.status === 401 || response.status === 403)) {
    throw new ProviderRequestError(400, error.message);
  }
  if (mode === "execute" && response.status === 401) {
    throw new ProviderRequestError(401, error.message);
  }
  if (mode === "execute" && response.status === 403) {
    throw new ProviderRequestError(403, error.message);
  }
  if (response.status === 400 || response.status === 422) {
    throw new ProviderRequestError(400, error.message);
  }

  throw new ProviderRequestError(response.status || 500, error.message);
}

async function readAnthropicError(response: Response, signal: AbortSignal) {
  const raw = await readProviderErrorTextBody(response, "Anthropic error response", signal);
  try {
    const payload = optionalRecord(JSON.parse(raw));
    const nestedError = optionalRecord(payload?.error);

    return {
      type: optionalString(nestedError?.type) ?? optionalString(payload?.type) ?? "provider_error",
      message: optionalString(nestedError?.message) ?? (raw || `anthropic request failed with ${response.status}`),
    };
  } catch {
    return {
      type: "provider_error",
      message: raw || `anthropic request failed with ${response.status}`,
    };
  }
}
