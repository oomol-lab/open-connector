import type {
  CredentialValidators,
  ExecutionContext,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { createHash } from "node:crypto";
import { compactObject, optionalRecord, optionalString } from "../../core/cast.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerInputError,
  providerUserAgent,
  ProviderRequestError,
  withRetryAfterSeconds,
  requiredInputString,
} from "../provider-runtime.ts";
import { minimaxTextModels, selectMinimaxModels } from "./text-models.ts";

const service = "minimax";
const minimaxApiBaseUrl = "https://api.minimax.io";
const minimaxChinaApiBaseUrl = "https://api.minimaxi.com";

type MinimaxRegion = "global" | "china";
interface MinimaxActionContext {
  apiKey: string;
  apiBaseUrl: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
}
type MinimaxActionHandler = (input: Record<string, unknown>, context: MinimaxActionContext) => Promise<unknown>;

const minimaxActionHandlers: ProviderActionHandlers<"minimax", MinimaxActionHandler> = {
  async list_models(input, context) {
    const payload = await minimaxGetJson("/v1/models", context);
    return input.include_legacy === true ? payload : selectMinimaxModels(payload);
  },
  retrieve_model(input, context) {
    const modelId = requiredInputString(input.modelId, "modelId");
    return minimaxGetJson(`/v1/models/${encodeURIComponent(modelId)}`, context);
  },
  create_response(input, context) {
    assertStreamingDisabled(input);
    return minimaxPostJson("/v1/responses", normalizeMinimaxBody(input), context);
  },
  estimate_input_tokens(input, context) {
    return minimaxPostJson("/v1/responses/input_tokens", normalizeMinimaxBody(input), context);
  },
  create_video_generation_v2(input, context) {
    return minimaxPostJson("/v2/video_generation", normalizeMinimaxVideoV2Body(input), context);
  },
  text_to_video(input, context) {
    return minimaxPostJson("/v1/video_generation", normalizeMinimaxVideoBody(input), context);
  },
  image_to_video(input, context) {
    return minimaxPostJson("/v1/video_generation", normalizeMinimaxVideoBody(input), context);
  },
  query_video_generation(input, context) {
    const taskId = requiredInputString(input.task_id, "task_id");
    return minimaxGetJson(`/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`, context);
  },
  query_video_generation_v2(input, context) {
    const taskId = requiredInputString(input.task_id, "task_id");
    return minimaxGetJson(`/v2/query/video_generation/${encodeURIComponent(taskId)}`, context);
  },
  list_video_generation_v2(input, context) {
    return minimaxGetJson(createVideoGenerationV2ListPath(input), context);
  },
  delete_video_generation_v2(input, context) {
    const taskId = requiredInputString(input.task_id, "task_id");
    return minimaxDeleteJson(`/v2/video_generation/${encodeURIComponent(taskId)}`, context);
  },
  download_video(input, context) {
    const fileId = requiredInputString(input.file_id, "file_id");
    return minimaxGetJson(`/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`, context);
  },
  text_to_audio(input, context) {
    assertStreamingDisabled(input);
    return minimaxPostJson("/v1/t2a_v2", normalizeMinimaxAudioBody(input), context);
  },
};

export const executors: ProviderExecutors = defineProviderExecutors<MinimaxActionContext>({
  service,
  handlers: minimaxActionHandlers,
  async createContext(context: ExecutionContext, fetcher: ProviderFetch): Promise<MinimaxActionContext> {
    const credential = await requireApiKeyCredential(context, service);
    return {
      apiKey: credential.apiKey,
      apiBaseUrl: minimaxBaseUrlForRegion(credential.values.region),
      fetcher,
      signal: context.signal,
    };
  },
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  async baseUrl(context) {
    const credential = await requireApiKeyCredential(context, service);
    const apiBaseUrl = optionalString(credential.metadata.apiBaseUrl) ?? minimaxApiBaseUrl;
    if (apiBaseUrl !== minimaxApiBaseUrl && apiBaseUrl !== minimaxChinaApiBaseUrl) {
      throw new ProviderRequestError(400, "minimax proxy requires an official regional apiBaseUrl");
    }
    return apiBaseUrl;
  },
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { "accept": "application/json", "content-type": "application/json" },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const region = readMinimaxRegion(input.values.region);
    const apiBaseUrl = minimaxBaseUrlForRegion(region);
    const payload = await minimaxGetJson("/v1/models", {
      apiKey: input.apiKey,
      apiBaseUrl,
      fetcher,
      signal,
    });
    return {
      profile: {
        accountId: `minimax:key:${createHash("sha256").update(input.apiKey).digest("hex").slice(0, 16)}`,
        displayName: "MiniMax API Key",
      },
      metadata: {
        apiBaseUrl,
        validationEndpoint: "/v1/models",
        availableModels: readModelIds(payload),
      },
    };
  },
};

async function minimaxGetJson(path: string, context: MinimaxActionContext): Promise<Record<string, unknown>> {
  return minimaxRequestJson(
    path,
    {
      method: "GET",
      headers: minimaxHeaders(context.apiKey, { accept: "application/json" }),
      signal: context.signal,
    },
    context.fetcher,
    context.apiBaseUrl,
  );
}

async function minimaxPostJson(
  path: string,
  body: Record<string, unknown>,
  context: MinimaxActionContext,
): Promise<Record<string, unknown>> {
  return minimaxRequestJson(
    path,
    {
      method: "POST",
      headers: minimaxHeaders(context.apiKey, {
        "accept": "application/json",
        "content-type": "application/json",
      }),
      body: JSON.stringify(body),
      signal: context.signal,
    },
    context.fetcher,
    context.apiBaseUrl,
  );
}

async function minimaxDeleteJson(path: string, context: MinimaxActionContext): Promise<Record<string, unknown>> {
  return minimaxRequestJson(
    path,
    {
      method: "DELETE",
      headers: minimaxHeaders(context.apiKey, { accept: "application/json" }),
      signal: context.signal,
    },
    context.fetcher,
    context.apiBaseUrl,
  );
}

async function minimaxRequestJson(
  path: string,
  init: RequestInit,
  fetcher: ProviderFetch,
  apiBaseUrl: string,
): Promise<Record<string, unknown>> {
  const url = new URL(path, apiBaseUrl);
  let response: Response;
  try {
    response = await fetcher(url.toString(), init);
  } catch (error) {
    throw new ProviderRequestError(
      502,
      `MiniMax request failed: ${error instanceof Error ? error.message : "Unknown transport error"}`,
    );
  }

  const payload = await readMinimaxPayload(response);
  if (!response.ok || hasMinimaxBodyError(payload)) {
    throw mapMinimaxError(response.ok ? 400 : response.status, payload, response);
  }
  return payload;
}

function minimaxHeaders(apiKey: string, headers: Record<string, string>): Record<string, string> {
  return {
    ...headers,
    "authorization": `Bearer ${apiKey}`,
    "user-agent": providerUserAgent,
  };
}

function normalizeMinimaxBody(input: Record<string, unknown>): Record<string, unknown> {
  const model = input.model === undefined ? minimaxTextModels[0] : requiredInputString(input.model, "model");
  const adaptiveOnly = model === "MiniMax-M3.1-Flash" || model === "MiniMax-M4";
  if (adaptiveOnly) {
    const effort = optionalRecord(input.reasoning)?.effort;
    if (effort !== undefined && !["low", "medium", "high", "xhigh", "max"].includes(String(effort))) {
      throw providerInputError(`${model} reasoning.effort must be low, medium, high, xhigh, or max`);
    }
    if (input.service_tier !== undefined) {
      throw providerInputError(`${model} does not support service_tier`);
    }
  }
  return compactObject({
    ...input,
    model,
    reasoning: adaptiveOnly
      ? { ...optionalRecord(input.reasoning), effort: optionalRecord(input.reasoning)?.effort ?? "max" }
      : input.reasoning,
    input: typeof input.input === "string" ? input.input.trim() : input.input,
    instructions: trimString(input.instructions),
    prompt_cache_key: trimString(input.prompt_cache_key),
  });
}

function readMinimaxRegion(value: unknown): MinimaxRegion {
  const region = optionalString(value)?.toLowerCase();
  if (!region || region === "global") {
    return "global";
  }
  if (region === "china") {
    return "china";
  }
  throw new ProviderRequestError(400, "minimax region must be global or china");
}

function minimaxBaseUrlForRegion(region: unknown): string {
  return readMinimaxRegion(region) === "china" ? minimaxChinaApiBaseUrl : minimaxApiBaseUrl;
}

function normalizeMinimaxVideoBody(input: Record<string, unknown>): Record<string, unknown> {
  return compactObject({
    ...input,
    model: trimString(input.model),
    prompt: trimString(input.prompt),
    first_frame_image: trimString(input.first_frame_image),
    resolution: trimString(input.resolution),
    callback_url: trimString(input.callback_url),
  });
}

function assertMinimaxVideoV2Input(input: Record<string, unknown>, ratio: string | undefined): void {
  const content = Array.isArray(input.content) ? input.content : [];
  let texts = 0;
  let firstFrames = 0;
  let lastFrames = 0;
  let references = 0;
  let videos = 0;
  let audios = 0;
  for (const rawItem of content) {
    const item = optionalRecord(rawItem);
    const type = optionalString(item?.type);
    if (type === "text") {
      texts += 1;
    } else if (type === "image_url") {
      const role = optionalString(item?.role);
      if (!role || role === "first_frame") firstFrames += 1;
      else if (role === "last_frame") lastFrames += 1;
      else if (role === "reference_image") references += 1;
    } else if (type === "video_url") {
      videos += 1;
    } else if (type === "audio_url") {
      audios += 1;
    }
  }
  const frameMode = firstFrames + lastFrames > 0;
  const referenceMode = references + videos + audios > 0;
  if (texts !== 1) {
    throw providerInputError("content must include exactly one text item");
  }
  if (frameMode && referenceMode) {
    throw providerInputError("frame images cannot be mixed with reference media");
  }
  if (firstFrames > 1 || lastFrames > 1 || references > 9 || videos > 3 || audios > 3) {
    throw providerInputError("content exceeds the supported media count");
  }
  if (!frameMode && !referenceMode && (ratio ?? "adaptive") === "adaptive") {
    throw providerInputError("text-only generation requires an explicit non-adaptive ratio");
  }
}

function normalizeMinimaxVideoV2Body(input: Record<string, unknown>): Record<string, unknown> {
  const ratio = optionalString(input.ratio);
  assertMinimaxVideoV2Input(input, ratio);
  return compactObject({
    ...input,
    model: trimString(input.model),
    resolution: trimString(input.resolution),
    ratio: trimString(input.ratio),
    callback_url: trimString(input.callback_url),
  });
}

function normalizeMinimaxAudioBody(input: Record<string, unknown>): Record<string, unknown> {
  return compactObject({
    ...input,
    model: trimString(input.model),
    text: trimString(input.text),
    language_boost: trimString(input.language_boost),
    output_format: trimString(input.output_format),
  });
}

function createVideoGenerationV2ListPath(input: Record<string, unknown>): string {
  const search = new URLSearchParams();
  appendQueryValue(search, "page_num", input.page_num);
  appendQueryValue(search, "page_size", input.page_size);

  const filter = optionalRecord(input.filter);
  if (filter) {
    appendQueryValue(search, "filter.status", filter.status);
    appendQueryValue(search, "filter.model", filter.model);
    appendQueryValue(search, "filter.task_type", filter.task_type);
    const taskIds = filter.task_ids;
    if (Array.isArray(taskIds)) {
      for (const taskId of taskIds) {
        appendQueryValue(search, "filter.task_ids", taskId);
      }
    }
  }

  const query = search.toString();
  return query ? `/v2/query/video_generation?${query}` : "/v2/query/video_generation";
}

function appendQueryValue(search: URLSearchParams, key: string, value: unknown): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    search.append(key, String(value));
    return;
  }
  const text = trimString(value);
  if (text) {
    search.append(key, text);
  }
}

async function readMinimaxPayload(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    if (response.ok) {
      throw new ProviderRequestError(502, "MiniMax returned malformed JSON");
    }
    return { detail: text };
  }
}

function mapMinimaxError(status: number, payload: Record<string, unknown>, response: Response): ProviderRequestError {
  const details = withRetryAfterSeconds(response, payload);
  const errorCode = readMinimaxErrorCode(payload);
  const message = readMinimaxErrorMessage(payload) ?? `MiniMax request failed with status ${status}`;

  if (status === 401 || status === 403 || errorCode === "1004" || errorCode === "2049") {
    return new ProviderRequestError(401, message, details);
  }
  if (status === 402 || errorCode === "1008" || errorCode === "2053") {
    return new ProviderRequestError(402, message, details, "insufficient_credit");
  }
  if (status === 429 || errorCode === "1002" || errorCode === "1039") {
    return new ProviderRequestError(429, message, details);
  }
  if (status >= 400 && status < 500) {
    return new ProviderRequestError(400, message, details);
  }
  return new ProviderRequestError(status >= 500 ? 502 : status || 502, message, details);
}

function hasMinimaxBodyError(payload: Record<string, unknown>): boolean {
  const statusCode = optionalRecord(payload.base_resp)?.status_code;
  if (typeof statusCode === "number") {
    return statusCode !== 0;
  }
  return typeof statusCode === "string" && statusCode.trim() !== "" && statusCode.trim() !== "0";
}

function readMinimaxErrorCode(payload: Record<string, unknown>): string | undefined {
  const candidates = [
    payload.code,
    optionalRecord(payload.error)?.code,
    optionalRecord(payload.base_resp)?.status_code,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return String(candidate);
    }
  }
  return undefined;
}

function readMinimaxErrorMessage(payload: Record<string, unknown>): string | undefined {
  return (
    optionalString(optionalRecord(payload.error)?.message) ??
    optionalString(payload.message) ??
    optionalString(payload.msg) ??
    optionalString(optionalRecord(payload.base_resp)?.status_msg) ??
    optionalString(payload.detail) ??
    optionalString(payload.error)
  );
}

function readModelIds(payload: Record<string, unknown>): string[] {
  const data = payload.data;
  if (!Array.isArray(data)) {
    return [];
  }
  return data
    .map((item) => optionalString(optionalRecord(item)?.id))
    .filter((item): item is string => item !== undefined);
}

function assertStreamingDisabled(input: Record<string, unknown>): void {
  if (input.stream === true) {
    throw new ProviderRequestError(400, "stream=true is not supported by connector actions");
  }
}

function trimString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}
