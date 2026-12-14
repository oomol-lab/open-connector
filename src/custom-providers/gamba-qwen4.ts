import type {
  ActionDefinition,
  CredentialValidationResult,
  CredentialValidators,
  ExecutionContext,
  ProviderDefinition,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../core/types.ts";
import type { CustomProvider } from "../provider.ts";

import { compactObject, looseArray, optionalRecord, optionalScalarString, optionalString } from "../core/cast.ts";
import { s } from "../core/json-schema.ts";
import { defineProviderAction } from "../core/provider-definition.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed } from "../core/request.ts";
import { requireApiKeyCredential } from "../providers/provider-credentials.ts";
import { defineProviderExecutors } from "../providers/provider-executors.ts";
import { defineProviderProxy } from "../providers/provider-proxy.ts";
import {
  createProviderFetch,
  providerInputError,
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderJsonBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../providers/provider-runtime.ts";

const service = "gamba_qwen4";
const requestLabel = "Gamba Qwen4";
const inferenceRequestTimeoutMs = 300_000;
const validationEndpoint = "/models";

interface GambaQwen4Context {
  apiKey: string;
  /** OpenAI-compatible `/v1` base URL without trailing slash. */
  baseUrl: string;
  defaultModel?: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}

interface GambaQwen4RequestInput {
  path: string;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  timeoutMs?: number;
}

interface GambaQwen4ErrorEnvelope {
  message?: string;
  type?: string;
  code?: string;
  param?: string;
}

const rawObjectSchema = s.looseObject("A JSON object returned by the Gamba Qwen4 endpoint.");
const rawObjectArraySchema = s.array("A list of JSON objects returned by the Gamba Qwen4 endpoint.", rawObjectSchema);
const noInputSchema = s.object("This action requires no input parameters.", {});

const modelListOutputSchema = s.looseRequiredObject("OpenAI-compatible list of available models.", {
  data: rawObjectArraySchema,
});

const chatCompletionsInputSchema = s.object(
  "Input parameters for creating an OpenAI-compatible chat completion on Gamba Qwen4.",
  {
    model: s.nonEmptyString("Model ID to invoke. Optional when a default model is configured on the connection."),
    messages: s.array("Ordered list of OpenAI-format conversation messages.", rawObjectSchema, { minItems: 1 }),
    temperature: s.number("Sampling temperature.", { minimum: 0, maximum: 2 }),
    top_p: s.number("Nucleus sampling parameter.", { minimum: 0, maximum: 1 }),
    max_tokens: s.positiveInteger("Maximum number of generated tokens."),
    max_completion_tokens: s.positiveInteger("Maximum number of completion tokens."),
    n: s.positiveInteger("Number of completion choices to generate."),
    stop: s.anyOf("Stop sequences for generation.", [
      s.nonEmptyString("A single stop sequence."),
      s.array("Multiple stop sequences.", s.nonEmptyString("A stop sequence."), { minItems: 1 }),
    ]),
    seed: s.integer("Seed for best-effort deterministic sampling."),
    presence_penalty: s.number("Presence penalty.", { minimum: -2, maximum: 2 }),
    frequency_penalty: s.number("Frequency penalty.", { minimum: -2, maximum: 2 }),
    tools: rawObjectArraySchema,
    tool_choice: s.anyOf("Tool selection strategy.", [s.stringEnum(["none", "auto", "required"]), rawObjectSchema]),
    response_format: rawObjectSchema,
    reasoning_effort: s.stringEnum(["none", "minimal", "low", "medium", "high"], {
      description: "Optional reasoning effort hint.",
    }),
    stream: s.boolean("Streaming is not supported by connector actions; omit or pass false."),
  },
  {
    required: ["messages"],
    optional: [
      "model",
      "temperature",
      "top_p",
      "max_tokens",
      "max_completion_tokens",
      "n",
      "stop",
      "seed",
      "presence_penalty",
      "frequency_penalty",
      "tools",
      "tool_choice",
      "response_format",
      "reasoning_effort",
      "stream",
    ],
    additionalProperties: true,
  },
);

const responsesInputSchema = s.object(
  "Input parameters for creating an OpenAI Responses API completion on Gamba Qwen4.",
  {
    model: s.nonEmptyString("Model ID to invoke. Optional when a default model is configured on the connection."),
    input: s.anyOf("Prompt string or array of structured input items.", [
      s.string("Plain text prompt."),
      s.array("Structured input messages or content items.", rawObjectSchema, { minItems: 1 }),
    ]),
    instructions: s.string("System or developer instructions prepended to the request."),
    temperature: s.number("Sampling temperature.", { minimum: 0, maximum: 2 }),
    top_p: s.number("Nucleus sampling parameter.", { minimum: 0, maximum: 1 }),
    max_output_tokens: s.positiveInteger("Maximum number of output tokens."),
    tools: rawObjectArraySchema,
    tool_choice: s.anyOf("Tool selection strategy.", [s.stringEnum(["none", "auto", "required"]), rawObjectSchema]),
    text: rawObjectSchema,
    reasoning: rawObjectSchema,
    previous_response_id: s.nonEmptyString("Previous response ID for multi-turn continuation."),
    store: s.boolean("Whether the upstream server should store the response."),
    metadata: rawObjectSchema,
    stream: s.boolean("Streaming is not supported by connector actions; omit or pass false."),
  },
  {
    required: ["input"],
    optional: [
      "model",
      "instructions",
      "temperature",
      "top_p",
      "max_output_tokens",
      "tools",
      "tool_choice",
      "text",
      "reasoning",
      "previous_response_id",
      "store",
      "metadata",
      "stream",
    ],
    additionalProperties: true,
  },
);

const gambaQwen4Actions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description: "List models served by the Gamba Qwen4 OpenAI-compatible `/v1/models` endpoint.",
    inputSchema: noInputSchema,
    outputSchema: modelListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "chat_completions",
    operationType: "read",
    description:
      "Create a chat completion via Gamba Qwen4 (`/v1/chat/completions`), falling back to the connection's default model when `model` is omitted.",
    inputSchema: chatCompletionsInputSchema,
    outputSchema: rawObjectSchema,
  }),
  defineProviderAction(service, {
    name: "responses",
    operationType: "read",
    description:
      "Create a response via Gamba Qwen4 (`/v1/responses`), falling back to the connection's default model when `model` is omitted.",
    inputSchema: responsesInputSchema,
    outputSchema: rawObjectSchema,
  }),
];

export const gambaQwen4Definition: ProviderDefinition = {
  service,
  displayName: requestLabel,
  description:
    "Call a self-hosted Gamba Qwen4 OpenAI-compatible gateway for chat completions, Responses API calls, and model discovery.",
  categories: ["AI", "Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "sk-...",
      description: "Bearer token for your self-hosted Gamba Qwen4 OpenAI-compatible gateway.",
      extraFields: [
        {
          key: "baseUrl",
          label: "Base URL",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "https://llm.example.com/v1",
          description:
            "OpenAI-compatible endpoint URL (with or without a trailing /v1). Public addresses work by default; private networks require OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK.",
        },
        {
          key: "defaultModel",
          label: "Default Model",
          inputType: "text",
          required: false,
          secret: false,
          placeholder: "qwen4-model-id",
          description:
            "Optional default model ID used when `model` is omitted from `chat_completions` or `responses`. If blank, the first model returned by `/v1/models` during validation is stored as the default.",
        },
      ],
    },
  ],
  actions: gambaQwen4Actions,
};

/**
 * Validate and normalize the Gamba Qwen4 OpenAI-compatible `/v1` base URL.
 * Accepts either `https://host` or `https://host/v1` and preserves any path prefix.
 */
export function normalizeGambaQwen4BaseUrl(
  value: unknown,
  allowPrivateNetwork: boolean = isPrivateNetworkAccessAllowed(),
): string {
  const raw = requiredInputString(value, "baseUrl");
  const url = assertPublicHttpUrl(raw, {
    fieldName: "baseUrl",
    createError: providerInputError,
    allowPrivateNetwork,
  });
  if (url.username || url.password) {
    throw providerInputError("baseUrl must not include credentials");
  }
  url.hash = "";
  url.search = "";
  const trimmedPath = url.pathname.replace(/\/+$/u, "");
  url.pathname = trimmedPath.endsWith("/v1") ? trimmedPath : `${trimmedPath}/v1`;
  return url.toString().replace(/\/+$/u, "");
}

function resolveGambaQwen4DefaultModel(
  values: Record<string, string>,
  metadata?: Record<string, unknown>,
): string | undefined {
  return optionalString(values.defaultModel) ?? optionalString(metadata?.defaultModel);
}

function createGambaQwen4Context(
  values: Record<string, string>,
  metadata: Record<string, unknown> | undefined,
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): GambaQwen4Context {
  const baseUrlValue = optionalString(values.baseUrl) ?? optionalString(metadata?.apiBaseUrl);
  return {
    apiKey,
    baseUrl: normalizeGambaQwen4BaseUrl(baseUrlValue),
    defaultModel: resolveGambaQwen4DefaultModel(values, metadata),
    fetcher,
    signal,
  };
}

function resolveRequestedModel(input: Record<string, unknown>, context: GambaQwen4Context): string {
  const model = optionalString(input.model) ?? context.defaultModel;
  if (!model) {
    throw providerInputError("model is required when no defaultModel is configured on the connection.");
  }
  return model;
}

function assertStreamingDisabled(input: Record<string, unknown>): void {
  if (input.stream === true) {
    throw providerInputError("stream=true is not supported by connector actions");
  }
}

function parseErrorEnvelope(text: string): GambaQwen4ErrorEnvelope {
  let payload: Record<string, unknown> | undefined;
  try {
    payload = optionalRecord(JSON.parse(text));
  } catch {
    return {};
  }
  const nested = optionalRecord(payload?.error);
  return {
    message:
      optionalString(nested?.message) ??
      optionalString(payload?.error) ??
      optionalString(payload?.detail) ??
      optionalString(optionalRecord(payload?.detail)?.error),
    type: optionalString(nested?.type),
    code: optionalScalarString(nested?.code),
    param: optionalString(nested?.param),
  };
}

async function readGambaQwen4Error(response: Response, signal?: AbortSignal): Promise<ProviderRequestError> {
  const text = await readProviderErrorTextBody(response, `${requestLabel} error response`, signal);
  const envelope = parseErrorEnvelope(text);
  const message = envelope.message ?? (text.trim() || `${requestLabel} request failed with HTTP ${response.status}`);
  const details = withRetryAfterSeconds(
    response,
    compactObject({
      status: response.status,
      type: envelope.type,
      code: envelope.code,
      param: envelope.param,
    }),
  );
  return new ProviderRequestError(response.status, message, details);
}

function gambaQwen4Request(input: GambaQwen4RequestInput, context: GambaQwen4Context): Promise<unknown> {
  return runProviderRequest(
    { signal: context.signal, label: requestLabel, timeoutMs: input.timeoutMs },
    async (signal) => {
      const headers = new Headers({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
      });
      if (input.body !== undefined) {
        headers.set("content-type", "application/json");
      }
      const response = await context.fetcher(`${context.baseUrl}${input.path}`, {
        method: input.method ?? "GET",
        headers,
        body: input.body === undefined ? undefined : JSON.stringify(compactObject(input.body)),
        signal,
      });
      if (!response.ok) {
        throw await readGambaQwen4Error(response, signal);
      }
      return readProviderJsonBody(response, {
        emptyBody: null,
        invalidJsonMessage: `${requestLabel} returned malformed JSON`,
      });
    },
  );
}

const gambaQwen4Executors: ProviderExecutors = defineProviderExecutors<GambaQwen4Context>({
  service,
  handlers: {
    list_models(_input, context) {
      return gambaQwen4Request({ path: "/models" }, context);
    },
    chat_completions(input, context) {
      assertStreamingDisabled(input);
      const body = {
        ...input,
        model: resolveRequestedModel(input, context),
      };
      return gambaQwen4Request(
        { path: "/chat/completions", method: "POST", body, timeoutMs: inferenceRequestTimeoutMs },
        context,
      );
    },
    responses(input, context) {
      assertStreamingDisabled(input);
      const body = {
        ...input,
        model: resolveRequestedModel(input, context),
      };
      return gambaQwen4Request(
        { path: "/responses", method: "POST", body, timeoutMs: inferenceRequestTimeoutMs },
        context,
      );
    },
  },
  async createContext(context: ExecutionContext, fetcher: typeof fetch): Promise<GambaQwen4Context> {
    const credential = await requireApiKeyCredential(context, service);
    return createGambaQwen4Context(credential.values, credential.metadata, credential.apiKey, fetcher, context.signal);
  },
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
});

const gambaQwen4Proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: async (context) => {
    const credential = await requireApiKeyCredential(context, service);
    const configured = optionalString(credential.metadata.apiBaseUrl) ?? optionalString(credential.values.baseUrl);
    if (!configured) {
      throw new ProviderRequestError(500, `${service} connection is missing baseUrl metadata`);
    }
    return normalizeGambaQwen4BaseUrl(configured);
  },
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  allowPrivateNetwork: isPrivateNetworkAccessAllowed,
  timeoutMs: inferenceRequestTimeoutMs,
  defaultHeaders: { accept: "application/json" },
  readError: (response) => readGambaQwen4Error(response),
});

const gambaQwen4CredentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    const guardedFetcher = createProviderFetch({ fetch: fetcher, allowPrivateNetwork: isPrivateNetworkAccessAllowed });
    const context = createGambaQwen4Context(input.values, undefined, input.apiKey, guardedFetcher, signal);
    const payload = optionalRecord(await gambaQwen4Request({ path: validationEndpoint }, context));
    const availableModels = looseArray(payload?.data)
      .map((model) => optionalString(optionalRecord(model)?.id))
      .filter((model): model is string => model !== undefined);
    const host = new URL(context.baseUrl).host;
    return {
      profile: {
        accountId: `${service}:${host}`,
        displayName: `${requestLabel} (${host})`,
      },
      metadata: compactObject({
        apiBaseUrl: context.baseUrl,
        defaultModel: context.defaultModel ?? availableModels[0],
        validationEndpoint,
        availableModels,
      }),
    };
  },
};

export const gambaQwen4: CustomProvider = {
  definition: gambaQwen4Definition,
  load: async () => ({
    executors: gambaQwen4Executors,
    proxy: gambaQwen4Proxy,
    credentialValidators: gambaQwen4CredentialValidators,
  }),
};
