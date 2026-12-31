import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { Buffer } from "node:buffer";
import {
  base64Bytes,
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { assertPublicHttpUrl, readBoundedResponseBytes } from "../../core/request.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { downloadUploadSource } from "../provider-files.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "flatkey";
const providerName = "Flatkey API";
const apiBaseUrl = "https://router.flatkey.ai";
// A video order waits for a task ID; an image order waits for the image itself.
const videoTimeoutMs = 120_000;
const imageTimeoutMs = 300_000;

// Reference images are held in memory until the order is sent, so they are bounded together as well as one by one.
const maxReferenceImageBytes = 20 * 1024 * 1024;
// Gemini models answer with the image itself, as base64. An order is paid by then, so a 4K image has to fit with room.
const maxResponseBytes = 70 * 1024 * 1024;

interface FlatkeyRequest {
  path: string;
  body?: Record<string, unknown>;
  /** Sent as multipart form data in place of a JSON body. */
  form?: FormData;
  timeoutMs?: number;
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
  return runProviderRequest({ label: providerName, signal: context.signal, timeoutMs: input.timeoutMs }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      fetcher: async (url, init) => {
        // Fixed API origin; a redirect must never replay the key or a paid request to another host.
        const response = await context.fetcher(url, { ...init, body: input.form ?? init?.body, redirect: "manual" });
        return response.ok ? new Response(await readAnswer(response, signal)) : response;
      },
      headers: { authorization: `Bearer ${context.apiKey}` },
      signal,
      method: input.form ? "POST" : undefined,
      path: input.path,
      body: input.body,
      phase: input.phase,
      readError: readFlatkeyError,
    }),
  );
}

function readAnswer(response: Response, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return readBoundedResponseBytes(response, {
    maxBytes: maxResponseBytes,
    fieldName: "Flatkey response",
    createError: providerResponseError,
    signal,
  });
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
  return raw ? requireHttpsUrl(raw, fieldName) : undefined;
}

function requireHttpsUrl(raw: string, fieldName: string): string {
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

async function buildImageRequest(
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<FlatkeyRequest> {
  const model = requiredInputString(input.model, "model");
  const prompt = requiredInputString(input.prompt, "prompt");
  const references = readFileUrls(input.reference_image_urls, "reference_image_urls");
  const { ratio, resolution, size, quality } = input;

  if (/^gemini/i.test(model)) {
    refuseImageFields({ size, quality }, "Gemini models take ratio and resolution, not size or quality");
    requireImageStorage(context);
    const parts: Record<string, unknown>[] = [{ text: prompt }];
    for (const file of await downloadReferenceImages(references, context)) {
      const data = Buffer.from(await file.arrayBuffer()).toString("base64");
      parts.push({ inlineData: { mimeType: file.type, data } });
    }
    return {
      path: `/v1beta/models/${encodeNonDotPathSegment(model)}:generateContent`,
      body: {
        contents: [{ role: "user", parts }],
        generationConfig: {
          responseModalities: ["TEXT", "IMAGE"],
          imageConfig: ratio || resolution ? { aspectRatio: ratio, imageSize: resolution } : undefined,
        },
      },
    };
  }
  if (/^seedream/i.test(model)) {
    refuseImageFields({ ratio, resolution, quality }, "Seedream models take size, not ratio, resolution, or quality");
    const image = references.length > 0 ? references : undefined;
    return {
      path: "/v1/images/generations",
      body: { model, prompt, image, size, watermark: false, response_format: "url" },
    };
  }

  let fields: Record<string, unknown>;
  if (/^grok/i.test(model)) {
    refuseImageFields({ size, quality }, "Grok models take ratio and resolution, not size or quality");
    fields = {
      model,
      prompt,
      aspect_ratio: ratio,
      resolution: optionalString(resolution)?.toLowerCase(),
      response_format: "url",
    };
  } else {
    refuseImageFields({ ratio, resolution }, "GPT Image models take size, not ratio or resolution");
    requireImageStorage(context);
    fields = { model, prompt, size, quality, temp_url: true };
  }
  return references.length > 0
    ? { path: "/v1/images/edits", form: await buildEditForm(fields, references, context) }
    : { path: "/v1/images/generations", body: fields };
}

/** A field that the model has no place for is refused, so that nobody pays for an image of another shape. */
function refuseImageFields(fields: Record<string, unknown>, message: string): void {
  if (Object.values(fields).some((value) => value !== undefined)) {
    throw providerInputError(message);
  }
}

/** A paid image must not get lost, so a model that can answer with the image bytes needs a place for them first. */
function requireImageStorage(context: ApiKeyProviderContext): void {
  if (!context.transitFiles) {
    throw new ProviderRequestError(
      503,
      "Gemini and GPT Image models can return image bytes, which need configured transit file storage",
    );
  }
}

async function buildEditForm(
  fields: Record<string, unknown>,
  references: string[],
  context: ApiKeyProviderContext,
): Promise<FormData> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) {
      form.set(name, String(value));
    }
  }
  for (const file of await downloadReferenceImages(references, context)) {
    form.append(references.length > 1 ? "image[]" : "image", file);
  }
  return form;
}

/** Seedream models read reference images from their address; every other model takes the files. */
async function downloadReferenceImages(urls: string[], context: ApiKeyProviderContext): Promise<File[]> {
  const files: File[] = [];
  let totalBytes = 0;
  for (const url of urls) {
    const { bytes, contentType } = await downloadUploadSource({
      url,
      fieldName: "reference_image_urls",
      // Every redirect comes through here as well, and must not take the download from https to http.
      fetcher: (target, init) =>
        context.fetcher(requireHttpsUrl(String(target), "reference_image_urls redirect"), init),
      signal: context.signal,
    });
    totalBytes += bytes.byteLength;
    if (totalBytes > maxReferenceImageBytes) {
      throw providerInputError("reference_image_urls must not exceed 20 MiB together");
    }
    const type = contentType?.split(";")[0]?.trim() ?? "";
    if (!type.startsWith("image/")) {
      throw providerInputError("reference_image_urls must return images");
    }
    files.push(new File([new Uint8Array(bytes)], `reference-${files.length + 1}.${type.slice(6)}`, { type }));
  }
  return files;
}

/** Gemini models put the image bytes into the parts of an answer; the others list a link or, without one, the bytes. */
async function readImages(payload: unknown, context: ApiKeyProviderContext): Promise<{ url: string }[]> {
  const answer = objectPayload(payload, "Flatkey image response");
  const images: { url: string }[] = [];
  for (const item of looseArray(answer.data).map(optionalRecord)) {
    const url = optionalString(item?.url) ?? (await storeImage(item?.b64_json, "image/png", context));
    if (url) {
      images.push({ url });
    }
  }
  for (const candidate of looseArray(answer.candidates).map(optionalRecord)) {
    for (const part of looseArray(optionalRecord(candidate?.content)?.parts).map(optionalRecord)) {
      const image = optionalRecord(part?.inlineData);
      const url = await storeImage(image?.data, optionalString(image?.mimeType) ?? "image/png", context);
      if (url) {
        images.push({ url });
      }
    }
  }
  if (images.length === 0) {
    throw new ProviderRequestError(502, "Flatkey did not return an image", { answer });
  }
  return images;
}

async function storeImage(data: unknown, type: string, context: ApiKeyProviderContext): Promise<string | undefined> {
  if (!optionalString(data)) {
    return undefined;
  }
  if (!context.transitFiles) {
    throw providerResponseError("Flatkey returned image bytes, which need configured transit file storage");
  }
  const bytes = base64Bytes(data, "Flatkey image", providerResponseError);
  try {
    const file = new File([bytes], `flatkey.${type.slice(6)}`, { type });
    return (await context.transitFiles.create(file)).downloadUrl;
  } catch {
    throw providerResponseError("Flatkey created the image, but it could not be stored");
  }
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
 * gateway's own error, or an answer without a task ID or an image leaves open which of the two happened, so the caller
 * learns where to look before ordering again. Only an error with Flatkey's code proves a refusal: a gateway can send a
 * message too.
 */
async function placeOrder<T>(order: () => Promise<T>): Promise<T> {
  try {
    return await order();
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

  async create_image(input, context) {
    const request = { ...(await buildImageRequest(input, context)), timeoutMs: imageTimeoutMs };
    return placeOrder(async () => ({ images: await readImages(await requestFlatkey(context, request), context) }));
  },

  async create_video(input, context) {
    const request = { path: "/v1/videos", body: buildVideoRequest(input), timeoutMs: videoTimeoutMs };
    return placeOrder(async () => {
      const task = objectPayload(await requestFlatkey(context, request), "Flatkey video task");
      if (!optionalString(task.id)) {
        throw new ProviderRequestError(502, "Flatkey did not return a video task ID", { task });
      }
      return task;
    });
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
