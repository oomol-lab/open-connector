import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { assertPublicHttpUrl } from "../../core/request.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "flatkey";
const providerName = "Flatkey API";
const apiBaseUrl = "https://router.flatkey.ai";
const createTimeoutMs = 120_000;

interface FlatkeyRequest {
  path: string;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

interface VideoFiles {
  firstFrame?: string;
  lastFrame?: string;
  referenceImages: string[];
  referenceVideos: string[];
}

type FlatkeyActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

function requestFlatkey(context: ApiKeyProviderContext, input: FlatkeyRequest): Promise<unknown> {
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.body ? createTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        // Fixed API origin; a redirect must never replay the key or a paid request to another host.
        fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
        headers: { authorization: `Bearer ${context.apiKey}` },
        signal,
        path: input.path,
        body: input.body,
        phase: input.phase,
        readError: readFlatkeyError,
      }),
  );
}

/** A refusal has a message and a code, at the top level for a video order and inside `error` everywhere else. */
function readRefusal(payload: unknown): { message: string; code?: string } | undefined {
  const body = optionalRecord(payload);
  const error = optionalRecord(body?.error) ?? body;
  const message = optionalString(error?.message);
  return message ? { message, code: optionalString(error?.code) } : undefined;
}

async function readFlatkeyError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const refusal = readRefusal(payload);
  const code = refusal?.code;
  const message = refusal?.message ?? `${providerName} request failed with HTTP ${response.status}`;

  // Flatkey answers 403, not 401, when the key is valid but its own spending limit is used up.
  if (response.status === 402 || code === "insufficient_user_quota" || code === "pre_consume_token_quota_failed") {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  const { status } = createJsonRequestError(providerName, response.status, payload, phase);
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

function readFileUrl(value: unknown, fieldName: string): string | undefined {
  const raw = optionalString(value);
  if (!raw) {
    return undefined;
  }
  const url = assertPublicHttpUrl(raw, { fieldName, createError: providerInputError });
  if (url.protocol !== "https:" || url.username || url.password) {
    throw providerInputError(`${fieldName} must be an https:// address without embedded credentials`);
  }
  return url.toString();
}

function readFileUrls(value: unknown, fieldName: string): string[] {
  return (optionalStringArray(value) ?? []).map((item) => {
    const url = readFileUrl(item, fieldName);
    if (!url) {
      throw providerInputError(`${fieldName} must not contain an empty address`);
    }
    return url;
  });
}

function buildVideoRequest(input: Record<string, unknown>): Record<string, unknown> {
  const model = requiredInputString(input.model, "model");
  const prompt = requiredInputString(input.prompt, "prompt");
  const duration = optionalInteger(input.duration);
  if (duration === undefined) {
    throw providerInputError("duration must be a whole number of seconds");
  }
  const request = { model, prompt, duration, resolution: requiredInputString(input.resolution, "resolution") };
  const files: VideoFiles = {
    firstFrame: readFileUrl(input.first_frame_url, "first_frame_url"),
    lastFrame: readFileUrl(input.last_frame_url, "last_frame_url"),
    referenceImages: readFileUrls(input.reference_image_urls, "reference_image_urls"),
    referenceVideos: readFileUrls(input.reference_video_urls, "reference_video_urls"),
  };

  if (/^kling/i.test(model)) {
    return { ...request, ...klingFields(input, files) };
  }
  if (/^grok/i.test(model)) {
    return { ...request, ...grokFields(input, files) };
  }
  if (/^minimax/i.test(model)) {
    return { ...request, ...minimaxFields(prompt, input, files) };
  }
  return { ...request, ...contentFields(prompt, input, files) };
}

/** Kling has one field per frame and none for references, shape, or sound, so those are refused instead of ignored. */
function klingFields(input: Record<string, unknown>, files: VideoFiles): Record<string, unknown> {
  if (files.referenceImages.length > 0 || files.referenceVideos.length > 0) {
    throw providerInputError("Kling models take first_frame_url and last_frame_url, not reference files");
  }
  if (input.ratio !== undefined || input.generate_audio !== undefined) {
    throw providerInputError("Kling models accept neither ratio nor generate_audio");
  }
  return { image: files.firstFrame, metadata: files.lastFrame ? { image_tail: files.lastFrame } : undefined };
}

/** Grok has one field for the first frame and one for all reference images, and takes only one of them. */
function grokFields(input: Record<string, unknown>, files: VideoFiles): Record<string, unknown> {
  if (files.lastFrame || files.referenceVideos.length > 0) {
    throw providerInputError("Grok models accept neither last_frame_url nor reference_video_urls");
  }
  if (files.firstFrame && files.referenceImages.length > 0) {
    throw providerInputError("Grok models take either first_frame_url or reference_image_urls, not both");
  }
  return {
    image: files.firstFrame,
    reference_images: files.referenceImages.length > 0 ? files.referenceImages.map((url) => ({ url })) : undefined,
    aspect_ratio: optionalString(input.ratio),
    generate_audio: optionalBoolean(input.generate_audio),
  };
}

/** MiniMax takes frames or references, and has no default shape for a video that starts from text alone. */
function minimaxFields(prompt: string, input: Record<string, unknown>, files: VideoFiles): Record<string, unknown> {
  const hasReferences = files.referenceImages.length > 0 || files.referenceVideos.length > 0;
  if (files.firstFrame && hasReferences) {
    throw providerInputError("MiniMax models take either frames or reference files, not both");
  }
  if (!files.firstFrame && !hasReferences && !optionalString(input.ratio)) {
    throw providerInputError("MiniMax models need ratio when no file is given");
  }
  return contentFields(prompt, input, files);
}

/** Seedance, Wan, HappyWan, MiniMax, and Magi take one list with the prompt and every file. */
function contentFields(prompt: string, input: Record<string, unknown>, files: VideoFiles): Record<string, unknown> {
  const image = (url: string, role: string) => ({ type: "image_url", image_url: { url }, role });
  return {
    content: [
      { type: "text", text: prompt },
      ...(files.firstFrame ? [image(files.firstFrame, "first_frame")] : []),
      ...(files.lastFrame ? [image(files.lastFrame, "last_frame")] : []),
      ...files.referenceImages.map((url) => image(url, "reference_image")),
      ...files.referenceVideos.map((url) => ({ type: "video_url", video_url: { url }, role: "reference_video" })),
    ],
    ratio: optionalString(input.ratio),
    generate_audio: optionalBoolean(input.generate_audio),
  };
}

/**
 * Places a paid order. Flatkey bills an order that it accepts and none that it refuses. A timeout, a lost connection, a
 * gateway's own error, or an answer without a task ID leaves open which of the two happened, so the caller learns where
 * to look before ordering again. Only an error with Flatkey's code proves a refusal: a gateway can send a message too.
 */
async function orderVideo(body: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  try {
    const task = objectPayload(await requestFlatkey(context, { path: "/v1/videos", body }), "Flatkey video task");
    if (!optionalString(task.id)) {
      throw new ProviderRequestError(502, "Flatkey did not return a video task ID", { task });
    }
    return task;
  } catch (error) {
    if (!(error instanceof ProviderRequestError) || error.status < 500 || readRefusal(error.details)?.code) {
      throw error;
    }
    throw new ProviderRequestError(
      error.status,
      `${error.message} (the order may have been accepted and billed; look at https://console.flatkey.ai/usage-logs/task before sending it again)`,
      error.details,
      error.code,
    );
  }
}

const flatkeyActionHandlers: ProviderActionHandlers<typeof service, FlatkeyActionHandler> = {
  async list_models(input, context) {
    const catalog = objectPayload(await requestFlatkey(context, { path: "/v1/models" }), "Flatkey model list");
    const models = arrayPayload(catalog.data, "Flatkey model list data");
    const type = optionalString(input.type);
    return { data: type ? models.filter((model) => optionalRecord(model)?.type === type) : models };
  },

  async create_video(input, context) {
    return orderVideo(buildVideoRequest(input), context);
  },

  async get_video(input, context) {
    const taskId = requiredInputString(input.task_id, "task_id");
    if (!/^[\w-]+$/.test(taskId)) {
      throw providerInputError("task_id must be the ID that create_video returned");
    }
    return objectPayload(await requestFlatkey(context, { path: `/v1/videos/${taskId}` }), "Flatkey video task");
  },

  async get_balance(_input, context) {
    return objectPayload(await requestFlatkey(context, { path: "/v1/credits" }), "Flatkey balance");
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, flatkeyActionHandlers);

export const credentialValidators: CredentialValidators = {
  // The model list needs a valid key and costs nothing.
  async apiKey(input, { fetcher, signal }) {
    const catalog = objectPayload(
      await requestFlatkey({ apiKey: input.apiKey, fetcher, signal }, { path: "/v1/models", phase: "validate" }),
      "Flatkey model list",
    );
    arrayPayload(catalog.data, "Flatkey model list data");
    return { metadata: { validationEndpoint: "/v1/models" } };
  },
};
