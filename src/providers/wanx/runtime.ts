import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import {
  compactObject,
  objectArray,
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRecord,
  optionalScalarString,
  optionalString,
  optionalStringArray,
  requiredString,
} from "../../core/cast.ts";
import {
  ProviderRequestError,
  withRetryAfterSeconds,
  providerResponseError,
  providerUserAgent,
  readProviderJsonBody,
  readProviderErrorBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import { defaultImageModel, defaultVideoModel } from "./actions.ts";

export const wanxApiBaseUrl = "https://dashscope.aliyuncs.com/api/v1";
const imagePath = "services/aigc/multimodal-generation/generation";
const videoPath = "services/aigc/video-generation/video-synthesis";

export const wanxActionHandlers: ProviderActionHandlers<"wanx", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async generate_image(input, context): Promise<unknown> {
    const payload = await requestJson(context, "POST", imagePath, buildImageBody(input));
    return normalizeImageResponse(requiredResponseRecord(payload, "image response"));
  },
  async submit_video_generation(input, context): Promise<unknown> {
    const payload = await requestJson(context, "POST", videoPath, buildVideoBody(input), true);
    const output = requiredResponseRecord(requiredResponseRecord(payload, "submit response").output, "output");
    return { taskId: requiredString(output.task_id, "output.task_id", providerResponseError) };
  },
  async get_video_generation(input, context): Promise<unknown> {
    const taskId = requiredInputString(input.taskId, "taskId");
    const payload = await requestJson(context, "GET", `tasks/${encodeURIComponent(taskId)}`);
    return normalizeVideoTask(payload, taskId);
  },
};

export function buildImageBody(input: Record<string, unknown>): Record<string, unknown> {
  const images = optionalStringArray(input.images) ?? [];
  return {
    model: optionalString(input.model) ?? defaultImageModel,
    input: {
      messages: [
        {
          role: "user",
          content: [{ text: requiredInputString(input.prompt, "prompt") }, ...images.map((image) => ({ image }))],
        },
      ],
    },
    parameters: compactObject({
      size: optionalString(input.size) ?? "2K",
      n: optionalInteger(input.imageCount) ?? 1,
      negative_prompt: optionalString(input.negativePrompt),
      prompt_extend: optionalBoolean(input.promptExtend) ?? true,
      watermark: optionalBoolean(input.watermark) ?? false,
      seed: optionalInteger(input.seed),
    }),
  };
}

const wanxMediaLimits: Record<string, number> = {
  first_frame: 1,
  last_frame: 1,
  reference_image: 10,
  reference_video: 5,
  reference_audio: 5,
  file: 1,
  link: 1,
};

export function buildVideoBody(input: Record<string, unknown>): Record<string, unknown> {
  const prompt = optionalString(input.prompt);
  const media =
    input.media === undefined
      ? undefined
      : objectArray(input.media, "media", inputError).map((item) => ({
          type: requiredString(item.type, "media.type", inputError),
          url: requiredString(item.url, "media.url", inputError),
        }));
  if (!prompt && (!media || media.length === 0)) {
    throw inputError("prompt or media is required");
  }
  const duration = input.duration === undefined ? 5 : optionalInteger(input.duration);
  if (duration === undefined || (duration !== -1 && (duration < 2 || duration > 30))) {
    throw inputError("duration must be -1 or an integer between 2 and 30");
  }
  const promptExtend = optionalBoolean(input.promptExtend) ?? true;
  if (media) {
    const counts = new Map<string, number>();
    for (const item of media) {
      counts.set(item.type, (counts.get(item.type) ?? 0) + 1);
    }
    for (const [type, maxCount] of Object.entries(wanxMediaLimits)) {
      if ((counts.get(type) ?? 0) > maxCount) {
        throw inputError(`Too many ${type} items`);
      }
    }
    const hasFirst = (counts.get("first_frame") ?? 0) > 0;
    const hasLast = (counts.get("last_frame") ?? 0) > 0;
    if (hasLast && !hasFirst) {
      throw inputError("A last frame requires a first frame");
    }
    if ((hasFirst || hasLast) && [...counts.keys()].some((type) => type !== "first_frame" && type !== "last_frame")) {
      throw inputError("Frame and reference modes cannot be combined");
    }
    const hasFile = (counts.get("file") ?? 0) > 0;
    const hasLink = (counts.get("link") ?? 0) > 0;
    if (hasFile && hasLink) {
      throw inputError("File and link inputs cannot be combined");
    }
    if ((hasFile || hasLink) && !promptExtend) {
      throw inputError("File and link inputs require prompt extension");
    }
  }
  return {
    model: optionalString(input.model) ?? defaultVideoModel,
    input: compactObject({ prompt, media }),
    parameters: compactObject({
      resolution: optionalString(input.resolution) ?? "1080P",
      ratio: optionalString(input.ratio) ?? "adaptive",
      duration,
      audio: optionalBoolean(input.audio) ?? true,
      prompt_extend: promptExtend,
      watermark: optionalBoolean(input.watermark) ?? false,
      seed: optionalInteger(input.seed),
    }),
  };
}

export function normalizeImageResponse(payload: Record<string, unknown>): Record<string, unknown> {
  const output = requiredResponseRecord(payload.output, "output");
  const usage = requiredResponseRecord(payload.usage, "usage");
  const images = objectArray(output.choices, "output.choices", providerResponseError).flatMap((choice) => {
    const message = optionalRecord(choice.message);
    if (!message) return [];
    return objectArray(message.content, "output.choices.message.content", providerResponseError).flatMap((item) => {
      const image = optionalString(item.image);
      return image ? [image] : [];
    });
  });
  if (images.length === 0) throw providerResponseError("Wanx returned no generated images");
  return {
    images,
    imageCount: optionalInteger(usage.image_count) ?? images.length,
    size: optionalString(usage.size),
  };
}

export function normalizeVideoTask(payload: unknown, fallbackTaskId: string): Record<string, unknown> {
  const response = requiredResponseRecord(payload, "task response");
  const output = requiredResponseRecord(response.output, "output");
  const taskId = optionalString(output.task_id) ?? fallbackTaskId;
  const status = requiredString(output.task_status, "output.task_status", providerResponseError);
  if (status === "PENDING" || status === "RUNNING") return { taskId, state: "processing" };
  if (status === "SUCCEEDED") {
    const usage = optionalRecord(response.usage);
    return compactObject({
      taskId,
      state: "succeeded",
      videoUrl: requiredString(output.video_url, "output.video_url", providerResponseError),
      duration: optionalNumber(usage?.duration) ?? optionalNumber(usage?.output_video_duration),
      resolution: normalizeWanxResolution(optionalScalarString(usage?.SR)),
      ratio: optionalString(usage?.ratio),
    });
  }
  if (status === "FAILED" || status === "CANCELED" || status === "UNKNOWN") {
    return compactObject({
      taskId,
      state: status === "FAILED" ? "failed" : status === "CANCELED" ? "cancelled" : "expired",
      error: compactObject({ code: optionalString(output.code), message: optionalString(output.message) }),
    });
  }
  throw providerResponseError(`Wanx returned an unknown task status: ${status}`);
}

export async function validateWanxCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  try {
    await requestJson({ apiKey, fetcher, signal }, "GET", "tasks/connector-credential-validation");
  } catch (error) {
    if (!(error instanceof ProviderRequestError) || error.status !== 404) throw error;
  }
  return {
    profile: { accountId: "wanx:api_key", displayName: "Wanx Model Studio API Key" },
    metadata: { apiBaseUrl: wanxApiBaseUrl },
  };
}

async function requestJson(
  context: ApiKeyProviderContext,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  asynchronous = false,
): Promise<unknown> {
  context.signal?.throwIfAborted();
  return runProviderRequest({ label: "Wanx", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(new URL(path, `${wanxApiBaseUrl}/`), {
      method,
      headers: compactHeaders({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "content-type": body ? "application/json" : undefined,
        "user-agent": providerUserAgent,
        "x-dashscope-async": asynchronous ? "enable" : undefined,
      }),
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    const payload = response.ok
      ? await readProviderJsonBody(response, {
          emptyBody: {},
          invalidJsonMessage: "Wanx returned an invalid JSON response",
        })
      : await readProviderErrorBody(response, "Wanx", signal);
    if (!response.ok) handleError(response, payload);
    return payload;
  });
}

function handleError(response: Response, payload: unknown): never {
  const record = optionalRecord(payload);
  const output = optionalRecord(record?.output);
  const code = optionalString(record?.code) ?? optionalString(output?.code);
  const message =
    optionalString(record?.message) ??
    optionalString(output?.message) ??
    optionalString(optionalRecord(record?.error)?.message) ??
    optionalString(payload) ??
    `Wanx request failed with HTTP ${response.status}`;
  const details = withRetryAfterSeconds(response, compactObject({ code, status: response.status }));
  if (response.status === 400 || response.status === 404 || response.status === 422)
    throw new ProviderRequestError(response.status === 404 ? 404 : 400, message, details, "invalid_input");
  if (response.status === 429) throw new ProviderRequestError(429, message, details);
  throw new ProviderRequestError(response.status >= 500 ? 502 : response.status, message, details);
}

function normalizeWanxResolution(value: string | undefined): string | undefined {
  // Upstream usage.SR can omit the trailing "P" (e.g. 480) or use lowercase (e.g. 720p).
  const normalized = value?.toUpperCase();
  if (!normalized) return undefined;
  return normalized.endsWith("P") || normalized.endsWith("K") ? normalized : `${normalized}P`;
}

function inputError(message: string): ProviderRequestError {
  return new ProviderRequestError(400, message, undefined, "invalid_input");
}

function compactHeaders(input: Record<string, string | undefined>): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(input)) if (value !== undefined) headers.set(key, value);
  return headers;
}
