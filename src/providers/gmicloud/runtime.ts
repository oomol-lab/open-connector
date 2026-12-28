import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  createProviderRetryDetails,
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  readRetryAfterSeconds,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";

export const gmicloudApiBaseUrl = "https://api.gmi-serving.com/v1";
/** A non-streaming completion can take far longer than the shared 30-second budget. */
export const gmicloudInferenceTimeoutMs = 300_000;
/** The video API is documented on the console host, with the same Bearer API key. */
const gmicloudVideoApiBaseUrl = "https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey";

type GmicloudActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface GmicloudRequestOptions {
  url: string;
  /** Sent as a JSON POST when present; the request is a GET otherwise. */
  body?: Record<string, unknown>;
  mode?: "validate" | "execute";
  timeoutMs?: number;
  context: ApiKeyProviderContext;
}

const gmicloudActionHandlers: ProviderActionHandlers<"gmicloud", GmicloudActionHandler> = {
  list_models: (_input, context) => listModels(context),
  create_chat_completion: createChatCompletion,
  list_video_models: listVideoModels,
  get_video_model: getVideoModel,
  submit_video_request: submitVideoRequest,
  get_video_request: getVideoRequest,
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("gmicloud", gmicloudActionHandlers);

export async function validateGmicloudCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  await listModels({ apiKey, fetcher, signal }, "validate");

  return {
    profile: { displayName: "GMI Cloud API Key" },
    metadata: { validationEndpoint: "/v1/models" },
  };
}

async function listModels(context: ApiKeyProviderContext, mode?: "validate"): Promise<unknown> {
  const payload = requiredResponseRecord(
    await gmicloudRequest({ url: `${gmicloudApiBaseUrl}/models`, mode, context }),
    "GMI Cloud model list",
  );
  if (!Array.isArray(payload.data)) {
    throw providerResponseError("GMI Cloud model list must include a data array");
  }
  return payload;
}

async function createChatCompletion(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  if (input.stream === true) {
    throw providerInputError("stream=true is not supported by connector actions");
  }
  const completion = requiredResponseRecord(
    await gmicloudRequest({
      url: `${gmicloudApiBaseUrl}/chat/completions`,
      body: input,
      timeoutMs: gmicloudInferenceTimeoutMs,
      context,
    }),
    "GMI Cloud chat completion",
  );
  if (!Array.isArray(completion.choices)) {
    throw providerResponseError("GMI Cloud chat completion must include a choices array");
  }
  return completion;
}

async function listVideoModels(_input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const payload = requiredResponseRecord(
    await gmicloudRequest({ url: `${gmicloudVideoApiBaseUrl}/models`, context }),
    "GMI Cloud video model list",
  );
  if (!Array.isArray(payload.model_ids)) {
    throw providerResponseError("GMI Cloud video model list must include a model_ids array");
  }
  return payload;
}

async function getVideoModel(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const model = encodeNonDotPathSegment(requiredInputString(input.model, "model"));
  const payload = requiredResponseRecord(
    await gmicloudRequest({ url: `${gmicloudVideoApiBaseUrl}/models/${model}`, context }),
    "GMI Cloud video model",
  );
  requiredResponseString(payload.model, "GMI Cloud video model id");
  return payload;
}

async function submitVideoRequest(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const body = { model: requiredInputString(input.model, "model"), payload: input.payload };
  return readVideoRequest(await gmicloudRequest({ url: `${gmicloudVideoApiBaseUrl}/requests`, body, context }));
}

async function getVideoRequest(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const id = encodeNonDotPathSegment(requiredInputString(input.requestId, "requestId"));
  return readVideoRequest(await gmicloudRequest({ url: `${gmicloudVideoApiBaseUrl}/requests/${id}`, context }));
}

function readVideoRequest(value: unknown): Record<string, unknown> {
  const request = requiredResponseRecord(value, "GMI Cloud video request");
  requiredResponseString(request.request_id, "GMI Cloud video request_id");
  requiredResponseString(request.status, "GMI Cloud video request status");
  return request;
}

async function gmicloudRequest(options: GmicloudRequestOptions): Promise<unknown> {
  const { context, timeoutMs } = options;
  return runProviderRequest({ label: "GMI Cloud", signal: context.signal, timeoutMs }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    });
    const init: RequestInit = { headers, signal };
    if (options.body) {
      init.method = "POST";
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(options.body);
    }

    const response = await context.fetcher(options.url, init);
    if (!response.ok) {
      const payload = await readProviderErrorBody(response, "GMI Cloud", signal);
      throw mapGmicloudError(response, payload, options.mode ?? "execute");
    }
    return readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "GMI Cloud returned invalid JSON",
    });
  });
}

/** The error body is not documented, so the common message shapes are read and the status decides the outcome. */
function mapGmicloudError(response: Response, payload: unknown, mode: "validate" | "execute"): ProviderRequestError {
  const body = optionalRecord(payload);
  const message =
    optionalString(optionalRecord(body?.error)?.message) ??
    optionalString(body?.error) ??
    optionalString(body?.message) ??
    optionalString(payload) ??
    `GMI Cloud request failed with status ${response.status}`;
  const details = createProviderRetryDetails(payload, readRetryAfterSeconds(response.headers));

  if (mode === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, details);
  }
  return new ProviderRequestError(response.status, message, details);
}
