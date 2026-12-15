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

import {
  base64Bytes,
  compactObject,
  looseArray,
  optionalRecord,
  optionalScalarString,
  optionalString,
} from "../core/cast.ts";
import { s } from "../core/json-schema.ts";
import { defineProviderAction } from "../core/provider-definition.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed, readBoundedResponseBytes } from "../core/request.ts";
import { requireApiKeyCredential } from "../providers/provider-credentials.ts";
import { defineProviderExecutors } from "../providers/provider-executors.ts";
import { defineProviderProxy } from "../providers/provider-proxy.ts";
import {
  createProviderFetch,
  providerFetch,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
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
const maxAudioSourceBytes = 25 * 1024 * 1024;
const supportedAudioFormats: readonly string[] = ["wav", "mp3", "m4a", "ogg", "webm"];
const supportedAudioFormatSet = new Set(supportedAudioFormats);
const audioMultipartEndpoints = new Set(["/audio/transcriptions", "/audio/translations"]);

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
  body?: Record<string, unknown> | FormData;
  timeoutMs?: number;
  allowPlainTextResponse?: boolean;
}

interface GambaQwen4AudioFile {
  bytes: Uint8Array<ArrayBuffer>;
  fileName: string;
  mimeType: string;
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

const textContentPartSchema = s.object(
  "Plain text content part.",
  {
    type: s.stringEnum(["text"], { description: "Text content part discriminator." }),
    text: s.string("Text content."),
  },
  {
    required: ["type", "text"],
    additionalProperties: true,
  },
);

const imageUrlContentPartSchema = s.object(
  "Image URL or data-URI content part.",
  {
    type: s.stringEnum(["image_url"], { description: "Image content part discriminator." }),
    image_url: s.object(
      "Image URL descriptor.",
      {
        url: s.nonEmptyString("Public image URL or base64 data URI."),
        detail: s.stringEnum(["auto", "low", "high"], { description: "Optional image detail level." }),
      },
      {
        required: ["url"],
        optional: ["detail"],
        additionalProperties: true,
      },
    ),
  },
  {
    required: ["type", "image_url"],
    additionalProperties: true,
  },
);

const inputAudioContentPartSchema = s.object(
  "Base64-encoded audio content part in OpenAI input_audio format.",
  {
    type: s.stringEnum(["input_audio"], { description: "Audio content part discriminator." }),
    input_audio: s.object(
      "Audio payload and format.",
      {
        data: s.nonEmptyString("Base64-encoded audio bytes."),
        format: s.stringEnum(supportedAudioFormats, {
          description: "Audio format (wav, mp3, m4a, ogg, or webm).",
        }),
      },
      {
        required: ["data", "format"],
        additionalProperties: true,
      },
    ),
  },
  {
    required: ["type", "input_audio"],
    additionalProperties: true,
  },
);

const chatMessageContentPartSchema = s.anyOf(
  "Multimodal content part (text, image_url, input_audio, or provider extension).",
  [textContentPartSchema, imageUrlContentPartSchema, inputAudioContentPartSchema, rawObjectSchema],
);

const chatMessageSchema = s.object(
  "OpenAI-compatible conversation message supporting plain text or multimodal content parts.",
  {
    role: s.nonEmptyString("Message role (for example: system, developer, user, assistant, or tool)."),
    content: s.anyOf("Plain text content, null, or an ordered list of multimodal content parts.", [
      s.nullableString("Plain text message content, or null for assistant tool-call messages."),
      s.array("Ordered multimodal content parts (text, image_url, input_audio, etc.).", chatMessageContentPartSchema, {
        minItems: 1,
      }),
    ]),
  },
  {
    required: ["role"],
    optional: ["content"],
    additionalProperties: true,
  },
);

const chatCompletionsInputSchema = s.object(
  "Input parameters for creating an OpenAI-compatible chat completion on Gamba Qwen4 (supports text, image_url, and input_audio content parts).",
  {
    model: s.nonEmptyString("Model ID to invoke. Optional when a default model is configured on the connection."),
    messages: s.array(
      "Ordered list of OpenAI-format conversation messages (plain text or multimodal content parts).",
      chatMessageSchema,
      { minItems: 1 },
    ),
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

const audioUploadFileSchema = s.object(
  "Audio file to upload as multipart/form-data. Supply either content_base64 or a public url.",
  {
    name: s.nonEmptyString(
      "Filename with extension (for example: voice.wav, clip.mp3, memo.m4a, note.ogg, or audio.webm).",
    ),
    mimetype: s.nonEmptyString("Optional MIME type; inferred from the filename extension when omitted."),
    content_base64: s.nonEmptyString("Base64-encoded audio bytes (max 25 MiB)."),
    url: s.nonEmptyString("Public HTTP(S) URL of the audio file to download and upload (max 25 MiB)."),
  },
  {
    required: ["name"],
    optional: ["mimetype", "content_base64", "url"],
  },
);

const audioTranscriptionsInputSchema = s.object(
  "Input parameters for transcribing spoken audio via Gamba Qwen4 (`/v1/audio/transcriptions`).",
  {
    file: audioUploadFileSchema,
    model: s.nonEmptyString("Model ID to invoke. Optional when a default model is configured on the connection."),
    language: s.nonEmptyString("Optional ISO-639-1 language code of the spoken audio (for example: en, zh, yue)."),
    prompt: s.string("Optional guiding prompt or vocabulary hint for transcription."),
    response_format: s.stringEnum(["json", "text", "srt", "verbose_json", "vtt"], {
      description: "Desired transcription output format.",
    }),
    temperature: s.number("Sampling temperature.", { minimum: 0, maximum: 1 }),
    stream: s.boolean("Streaming is not supported by connector actions; omit or pass false."),
  },
  {
    required: ["file"],
    optional: ["model", "language", "prompt", "response_format", "temperature", "stream"],
    additionalProperties: true,
  },
);

const audioTranscriptionsOutputSchema = s.object(
  "Transcription result returned by Gamba Qwen4 (`/v1/audio/transcriptions`).",
  {
    text: s.string("Transcribed text."),
  },
  {
    optional: ["text"],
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
      "Create a chat completion via Gamba Qwen4 (`/v1/chat/completions`), supporting plain text and multimodal content parts (`text`, `image_url`, `input_audio`) and falling back to the connection's default model when `model` is omitted.",
    inputSchema: chatCompletionsInputSchema,
    outputSchema: rawObjectSchema,
  }),
  defineProviderAction(service, {
    name: "audio_transcriptions",
    operationType: "read",
    description:
      "Transcribe spoken audio via Gamba Qwen4 (`/v1/audio/transcriptions`) using multipart/form-data (`wav`, `mp3`, `m4a`, `ogg`, `webm`), falling back to the connection's default model when `model` is omitted.",
    inputSchema: audioTranscriptionsInputSchema,
    outputSchema: audioTranscriptionsOutputSchema,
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
    "Call a self-hosted Gamba Qwen4 OpenAI-compatible gateway for multimodal chat completions (text, image, audio), audio transcriptions, Responses API calls, and model discovery.",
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
            "Optional default model ID used when `model` is omitted from `chat_completions`, `audio_transcriptions`, or `responses`. If blank, the first model returned by `/v1/models` during validation is stored as the default.",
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

function resolveRequestedModel(input: Record<string, unknown>, defaultModel?: string): string {
  const model = optionalString(input.model) ?? defaultModel;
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

function validateChatCompletionAudioParts(messages: unknown): void {
  if (!Array.isArray(messages)) {
    return;
  }
  for (const message of messages) {
    const content = optionalRecord(message)?.content;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const part of content) {
      const partRecord = optionalRecord(part);
      if (partRecord?.type !== "input_audio") {
        continue;
      }
      const inputAudio = optionalRecord(partRecord.input_audio);
      if (!inputAudio) {
        throw providerInputError("messages[].content[].input_audio must be an object");
      }
      requiredInputString(inputAudio.data, "messages[].content[].input_audio.data");
      const format = requiredInputString(inputAudio.format, "messages[].content[].input_audio.format").toLowerCase();
      if (!supportedAudioFormatSet.has(format)) {
        throw providerInputError(
          `messages[].content[].input_audio.format must be one of: ${supportedAudioFormats.join(", ")}`,
        );
      }
    }
  }
}

function inferAudioMimeType(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  switch (ext) {
    case "wav":
      return "audio/wav";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    case "ogg":
      return "audio/ogg";
    case "webm":
      return "audio/webm";
    case "flac":
      return "audio/flac";
    default:
      return "application/octet-stream";
  }
}

function normalizeContentTypeHeader(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }
  const [contentType] = value.split(";", 1);
  return optionalString(contentType)?.toLowerCase();
}

async function resolveGambaQwen4AudioFile(fileInput: unknown, signal?: AbortSignal): Promise<GambaQwen4AudioFile> {
  const file = optionalRecord(fileInput);
  if (!file) {
    throw providerInputError("file is required");
  }
  const fileName = requiredInputString(file.name, "file.name");
  const contentBase64 = optionalString(file.content_base64);
  const url = optionalString(file.url);
  if (!contentBase64 && !url) {
    throw providerInputError("file must include either content_base64 or url");
  }
  if (contentBase64 && url) {
    throw providerInputError("provide only one of file.content_base64 or file.url");
  }

  const explicitMimeType = optionalString(file.mimetype);
  if (contentBase64) {
    const bytes = base64Bytes(contentBase64, "file.content_base64", providerInputError);
    if (bytes.byteLength > maxAudioSourceBytes) {
      throw providerInputError(`file.content_base64 exceeds ${maxAudioSourceBytes} bytes`);
    }
    return {
      bytes,
      fileName,
      mimeType: explicitMimeType ?? inferAudioMimeType(fileName),
    };
  }

  // User-supplied download URLs are always validated and fetched public-only.
  assertPublicHttpUrl(url!, {
    fieldName: "file.url",
    createError: providerInputError,
  });
  return runProviderRequest({ signal, label: `${requestLabel} audio source` }, async (requestSignal) => {
    const response = await providerFetch(url!, { signal: requestSignal });
    if (!response.ok) {
      throw providerResponseError(`failed to fetch file.url with HTTP ${response.status}`);
    }
    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: maxAudioSourceBytes,
      fieldName: "file.url",
      createError: providerInputError,
      signal: requestSignal,
    });
    if (bytes.byteLength === 0) {
      throw providerInputError("file.url returned an empty audio body");
    }
    return {
      bytes,
      fileName,
      mimeType:
        explicitMimeType ??
        normalizeContentTypeHeader(response.headers.get("content-type")) ??
        inferAudioMimeType(fileName),
    };
  });
}

function appendMultipartField(formData: FormData, key: string, value: unknown): void {
  if (value === undefined || value === null) {
    return;
  }
  formData.append(key, optionalScalarString(value) ?? JSON.stringify(value));
}

async function buildGambaQwen4AudioFormData(
  input: Record<string, unknown>,
  model: string,
  signal?: AbortSignal,
): Promise<FormData> {
  const audioFile = await resolveGambaQwen4AudioFile(input.file, signal);
  const formData = new FormData();
  formData.set("file", new File([audioFile.bytes], audioFile.fileName, { type: audioFile.mimeType }));
  formData.set("model", model);

  for (const [key, value] of Object.entries(input)) {
    if (key === "file" || key === "model" || key === "stream" || value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        appendMultipartField(formData, `${key}[]`, item);
      }
      continue;
    }
    appendMultipartField(formData, key, value);
  }

  return formData;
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
      const body = input.body;
      const requestBody: BodyInit | undefined =
        body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(compactObject(body));
      const headers = new Headers({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
      });
      if (body !== undefined && !(body instanceof FormData)) {
        headers.set("content-type", "application/json");
      }
      const response = await context.fetcher(`${context.baseUrl}${input.path}`, {
        method: input.method ?? "GET",
        headers,
        body: requestBody,
        signal,
      });
      if (!response.ok) {
        throw await readGambaQwen4Error(response, signal);
      }
      if (input.allowPlainTextResponse) {
        const contentType = normalizeContentTypeHeader(response.headers.get("content-type"));
        if (contentType && contentType !== "application/json" && !contentType.endsWith("+json")) {
          return { text: await response.text() };
        }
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
      validateChatCompletionAudioParts(input.messages);
      const body = {
        ...input,
        model: resolveRequestedModel(input, context.defaultModel),
      };
      return gambaQwen4Request(
        { path: "/chat/completions", method: "POST", body, timeoutMs: inferenceRequestTimeoutMs },
        context,
      );
    },
    async audio_transcriptions(input, context) {
      assertStreamingDisabled(input);
      const model = resolveRequestedModel(input, context.defaultModel);
      const formData = await buildGambaQwen4AudioFormData(input, model, context.signal);
      return gambaQwen4Request(
        {
          path: "/audio/transcriptions",
          method: "POST",
          body: formData,
          timeoutMs: inferenceRequestTimeoutMs,
          allowPlainTextResponse: true,
        },
        context,
      );
    },
    responses(input, context) {
      assertStreamingDisabled(input);
      const body = {
        ...input,
        model: resolveRequestedModel(input, context.defaultModel),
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
  async customizeRequest({ method, endpoint, body, setBody, credential, context }) {
    if (method.toUpperCase() !== "POST" || !audioMultipartEndpoints.has(endpoint)) {
      return;
    }
    const bodyRecord = optionalRecord(body);
    if (!bodyRecord || !optionalRecord(bodyRecord.file)) {
      return;
    }
    const defaultModel =
      credential?.authType === "api_key"
        ? resolveGambaQwen4DefaultModel(credential.values, credential.metadata)
        : undefined;
    const model = resolveRequestedModel(bodyRecord, defaultModel);
    setBody(await buildGambaQwen4AudioFormData(bodyRecord, model, context.signal));
  },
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
