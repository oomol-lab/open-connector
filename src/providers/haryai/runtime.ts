import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  base64Bytes,
  looseArray,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { assertPublicHttpUrl } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { downloadUploadSource } from "../provider-files.ts";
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

export const haryaiApiBaseUrl = "https://api.haryai.com";

const modelsPath = "/v1/models";
const videoTasksPath = "/api/v3/contents/generations/tasks";
const wanSubmitPath = "/api/v1/services/aigc/video-generation/video-synthesis";
const wanTasksPath = "/api/v1/tasks";

// A submission waits for the upstream to accept the task; an image request waits for the image itself.
const submitTimeoutMs = 120_000;
const imageTimeoutMs = 600_000;

// Reference images are held in memory until the form is sent, so they are bounded together as well as one by one.
const maxReferenceImageBytes = 64 * 1024 * 1024;

/** ModelArk's task statuses, mapped to the ones the actions report. */
const videoTaskStatuses = new Map([
  ["created", "queued"],
  ["queued", "queued"],
  ["running", "running"],
  ["succeeded", "succeeded"],
  ["failed", "failed"],
  ["cancelled", "failed"],
  ["expired", "failed"],
]);

type HaryaiActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface HaryaiRequestOptions {
  path: string;
  /** Sent as a POST when present, JSON unless it is form data; the request is a GET otherwise. */
  body?: Record<string, unknown> | FormData;
  headers?: Record<string, string>;
  timeoutMs?: number;
  mode?: "validate" | "execute";
  /** Called once the upstream answers with success, before the reply is read. */
  onAccepted?: () => void;
  context: ApiKeyProviderContext;
}

interface VideoMedia {
  kind: "image" | "video" | "audio";
  role: "first_frame" | "last_frame" | "reference_image" | "reference_video" | "reference_audio";
  url: string;
}

const haryaiActionHandlers: ProviderActionHandlers<"haryai", HaryaiActionHandler> = {
  list_models: listModels,
  create_video_task: createVideoTask,
  render_video_draft: renderVideoDraft,
  get_video_task: getVideoTask,
  list_video_tasks: listVideoTasks,
  create_wan_video_task: createWanVideoTask,
  get_wan_video_task: getWanVideoTask,
  generate_image: generateImage,
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("haryai", haryaiActionHandlers);

/** The model list needs a valid key and costs nothing. It names no account, so no profile is claimed. */
export async function validateHaryaiCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  readModels(await haryaiRequest({ path: modelsPath, mode: "validate", context: { apiKey, fetcher, signal } }));
  return { metadata: { validationEndpoint: modelsPath } };
}

async function listModels(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const type = optionalString(input.type);
  const types = type ? [type] : ["video", "image"];
  const models = readModels(await haryaiRequest({ path: modelsPath, context }));
  return { models: models.filter((model) => types.includes(optionalString(model.model_type) ?? "")) };
}

function readModels(payload: unknown): Record<string, unknown>[] {
  const list = requiredResponseRecord(payload, "HaryAI model list");
  if (!Array.isArray(list.data)) {
    throw providerResponseError("HaryAI model list must include a data array");
  }
  return list.data.map((item) => requiredResponseRecord(item, "HaryAI model"));
}

async function createVideoTask(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const content: Record<string, unknown>[] = readVideoMedia(input).map((media) => ({
    type: `${media.kind}_url`,
    [`${media.kind}_url`]: { url: media.url },
    role: media.role,
  }));
  const prompt = optionalString(input.prompt);
  if (prompt) {
    content.unshift({ type: "text", text: prompt });
  }
  if (content.length === 0) {
    throw providerInputError("prompt or a media URL is required");
  }

  return submitVideoTask(
    {
      model: requiredInputString(input.model, "model"),
      content,
      duration: requiredDuration(input),
      resolution: input.resolution,
      ratio: input.ratio,
      generate_audio: input.generateAudio,
      watermark: input.watermark,
      draft: input.draft,
      return_last_frame: input.returnLastFrame,
      omni_reference_task_type: input.referenceTask,
      output_format: input.outputFormat,
    },
    context,
  );
}

async function renderVideoDraft(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const id = requiredInputString(input.draftTaskId, "draftTaskId");
  return submitVideoTask(
    {
      model: requiredInputString(input.model, "model"),
      content: [{ type: "draft_task", draft_task: { id } }],
    },
    context,
  );
}

async function submitVideoTask(body: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  return billedRequest("look for the task with list_video_tasks", async (onAccepted) => {
    const payload = await haryaiRequest({
      path: videoTasksPath,
      body,
      timeoutMs: submitTimeoutMs,
      onAccepted,
      context,
    });
    const task = requiredResponseRecord(payload, "HaryAI video task");
    return { taskId: requiredResponseString(task.id, "HaryAI video task id") };
  });
}

async function getVideoTask(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const id = encodeNonDotPathSegment(requiredInputString(input.taskId, "taskId"));
  return { task: readVideoTask(await haryaiRequest({ path: `${videoTasksPath}/${id}`, context })) };
}

async function listVideoTasks(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const query = new URLSearchParams({
    page_num: String(optionalInteger(input.page) ?? 1),
    page_size: String(optionalInteger(input.pageSize) ?? 20),
  });
  const status = optionalString(input.status);
  if (status) {
    query.set("filter.status", status);
  }
  const model = optionalString(input.model);
  if (model) {
    query.set("filter.model", model);
  }
  for (const id of optionalStringArray(input.taskIds) ?? []) {
    query.append("filter.task_ids", id);
  }

  const payload = await haryaiRequest({ path: `${videoTasksPath}?${query}`, context });
  const list = requiredResponseRecord(payload, "HaryAI video task list");
  if (!Array.isArray(list.items)) {
    throw providerResponseError("HaryAI video task list must include an items array");
  }
  return { tasks: list.items.map(readVideoTask), total: optionalInteger(list.total) ?? list.items.length };
}

function readVideoTask(value: unknown): Record<string, unknown> {
  const task = requiredResponseRecord(value, "HaryAI video task");
  requiredResponseString(task.id, "HaryAI video task id");
  const upstreamStatus = requiredResponseString(task.status, "HaryAI video task status");
  const status = videoTaskStatuses.get(upstreamStatus);
  if (!status) {
    throw providerResponseError(`HaryAI video task has an unknown status: ${upstreamStatus}`);
  }
  return { ...task, status };
}

async function createWanVideoTask(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const media = readVideoMedia(input).map(({ role, url }) => ({ type: role, url }));
  const body = {
    model: requiredInputString(input.model, "model"),
    input: { prompt: requiredInputString(input.prompt, "prompt"), media: media.length > 0 ? media : undefined },
    parameters: {
      duration: requiredDuration(input),
      resolution: optionalString(input.resolution)?.toUpperCase(),
      ratio: input.ratio,
      audio: input.generateAudio,
      watermark: input.watermark,
      return_last_frame: input.returnLastFrame,
      reference_task_type: input.referenceTask,
      output_format: input.outputFormat,
      seed: input.seed,
      prompt_extend: input.promptExtend,
    },
  };

  return billedRequest("check the account's usage", async (onAccepted) => {
    const payload = await haryaiRequest({
      path: wanSubmitPath,
      body,
      headers: { "x-dashscope-async": "enable" },
      timeoutMs: submitTimeoutMs,
      onAccepted,
      context,
    });
    const task = requiredResponseRecord(optionalRecord(payload)?.output, "HaryAI Wan response output");
    return { taskId: requiredResponseString(task.task_id, "HaryAI Wan task id") };
  });
}

async function getWanVideoTask(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const id = encodeNonDotPathSegment(requiredInputString(input.taskId, "taskId"));
  const payload = await haryaiRequest({ path: `${wanTasksPath}/${id}`, context });
  const task = requiredResponseRecord(optionalRecord(payload)?.output, "HaryAI Wan response output");
  requiredResponseString(task.task_status, "HaryAI Wan task status");
  return { task };
}

async function generateImage(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const model = requiredInputString(input.model, "model");
  // GPT-Image follows OpenAI: it always answers with image bytes and names repeated uploads image[].
  const isGptImage = model.startsWith("gpt-image");
  if (isGptImage && !context.transitFiles) {
    throw new ProviderRequestError(503, "GPT-Image returns image bytes, which need configured transit file storage");
  }

  const fields: Record<string, unknown> = {
    model,
    prompt: requiredInputString(input.prompt, "prompt"),
    size: input.size,
    aspect_ratio: input.aspectRatio,
    image_size: input.imageSize,
    quality: input.quality,
    n: input.count,
    response_format: isGptImage ? undefined : "url",
  };
  const references = readMediaUrls(input, "referenceImageUrls");
  const form = references.length > 0 ? await buildEditForm(fields, references, isGptImage, context) : undefined;

  return billedRequest("check the account's usage", async (onAccepted) => {
    const payload = await haryaiRequest({
      path: form ? "/v1/images/edits" : "/v1/images/generations",
      body: form ?? fields,
      timeoutMs: imageTimeoutMs,
      onAccepted,
      context,
    });
    const items = looseArray(requiredResponseRecord(payload, "HaryAI image response").data);
    if (items.length === 0) {
      throw providerResponseError("HaryAI image response has no images");
    }
    const images: { url: string }[] = [];
    for (const [index, item] of items.entries()) {
      images.push({ url: await readImageUrl(requiredResponseRecord(item, "HaryAI image"), index, context) });
    }
    return { images };
  });
}

async function buildEditForm(
  fields: Record<string, unknown>,
  references: string[],
  isGptImage: boolean,
  context: ApiKeyProviderContext,
): Promise<FormData> {
  const form = new FormData();
  let totalBytes = 0;
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) {
      form.set(name, String(value));
    }
  }
  for (const [index, url] of references.entries()) {
    const source = await downloadUploadSource({
      url,
      fieldName: "referenceImageUrls",
      fetcher: context.fetcher,
      signal: context.signal,
    });
    totalBytes += source.bytes.byteLength;
    if (totalBytes > maxReferenceImageBytes) {
      throw providerInputError("referenceImageUrls must not exceed 64 MiB together");
    }
    const type = source.contentType?.split(";")[0]?.trim() ?? "";
    if (!type.startsWith("image/")) {
      throw providerInputError("referenceImageUrls must return images");
    }
    const file = new File([new Uint8Array(source.bytes)], `reference-${index + 1}.${type.slice(6)}`, { type });
    form.append(isGptImage ? "image[]" : "image", file);
  }
  return form;
}

async function readImageUrl(
  image: Record<string, unknown>,
  index: number,
  context: ApiKeyProviderContext,
): Promise<string> {
  const encoded = optionalString(image.b64_json);
  if (!encoded || !context.transitFiles) {
    return requiredResponseString(image.url, "HaryAI image url");
  }
  const bytes = base64Bytes(encoded, "HaryAI image", providerResponseError);
  const file = new File([bytes], `haryai-${index + 1}.png`, { type: "image/png" });
  try {
    return (await context.transitFiles.create(file)).downloadUrl;
  } catch {
    throw providerResponseError("HaryAI generated the image, but it could not be stored");
  }
}

/** Collects frames and references in one order, so "image 1" in a prompt means the first image listed. */
function readVideoMedia(input: Record<string, unknown>): VideoMedia[] {
  const media: VideoMedia[] = [];
  if (input.firstFrameUrl !== undefined) {
    media.push({ kind: "image", role: "first_frame", url: requiredMediaUrl(input.firstFrameUrl, "firstFrameUrl") });
  }
  if (input.lastFrameUrl !== undefined) {
    media.push({ kind: "image", role: "last_frame", url: requiredMediaUrl(input.lastFrameUrl, "lastFrameUrl") });
  }
  const frameCount = media.length;
  for (const kind of ["image", "video", "audio"] as const) {
    const fieldName = `reference${kind.charAt(0).toUpperCase()}${kind.slice(1)}Urls`;
    for (const url of readMediaUrls(input, fieldName)) {
      media.push({ kind, role: `reference_${kind}`, url });
    }
  }
  if (frameCount > 0 && media.length > frameCount) {
    throw providerInputError("firstFrameUrl and lastFrameUrl cannot be combined with reference media");
  }
  return media;
}

function readMediaUrls(input: Record<string, unknown>, fieldName: string): string[] {
  return looseArray(input[fieldName]).map((url) => requiredMediaUrl(url, fieldName));
}

/** The upstream fetches these URLs itself, so the guarded fetch never sees them: check them here. */
function requiredMediaUrl(value: unknown, fieldName: string): string {
  const url = assertPublicHttpUrl(requiredInputString(value, fieldName), {
    fieldName,
    createError: providerInputError,
  });
  if (url.protocol !== "https:") {
    throw providerInputError(`${fieldName} must use https`);
  }
  if (url.username || url.password) {
    throw providerInputError(`${fieldName} must not contain credentials`);
  }
  return url.toString();
}

/** Without a duration the API holds the price of the model's longest clip, so it is never left out. */
function requiredDuration(input: Record<string, unknown>): number {
  const duration = optionalInteger(input.duration);
  if (duration === undefined) {
    throw providerInputError("duration is required");
  }
  return duration;
}

/**
 * Runs a request that is billed once accepted. The API has no idempotency key, so after a timeout, a lost
 * connection or a failure to read or store a successful reply, the caller is told how to find out whether it
 * went through. A refusal by the upstream was not billed and passes unchanged.
 */
async function billedRequest<T>(check: string, request: (onAccepted: () => void) => Promise<T>): Promise<T> {
  let accepted = false;
  try {
    return await request(() => {
      accepted = true;
    });
  } catch (error) {
    if (error instanceof ProviderRequestError && (accepted || error.status >= 500)) {
      // Once accepted, a local 4xx such as the reply size limit is not the caller's input error.
      const local = error.status < 500;
      throw new ProviderRequestError(
        local ? 502 : error.status,
        `${error.message} (the request may have been accepted and billed; ${check} before sending it again)`,
        error.details,
        local ? undefined : error.code,
      );
    }
    throw error;
  }
}

async function haryaiRequest(options: HaryaiRequestOptions): Promise<unknown> {
  const { body, context } = options;
  return runProviderRequest(
    { label: "HaryAI", signal: context.signal, timeoutMs: options.timeoutMs },
    async (signal) => {
      const headers = new Headers({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
        ...options.headers,
      });
      const init: RequestInit = { headers, signal };
      if (body instanceof FormData) {
        init.method = "POST";
        init.body = body;
      } else if (body) {
        init.method = "POST";
        headers.set("content-type", "application/json");
        init.body = JSON.stringify(body);
      }

      const response = await context.fetcher(new URL(options.path, haryaiApiBaseUrl), init);
      if (!response.ok) {
        const payload = await readProviderErrorBody(response, "HaryAI", signal);
        throw mapHaryaiError(response, payload, options.mode ?? "execute");
      }
      options.onAccepted?.();
      return readProviderJsonBody(response, {
        emptyBody: undefined,
        invalidJsonMessage: "HaryAI returned invalid JSON",
      });
    },
  );
}

/** Errors arrive as `{ error: { code, message } }`, and from the Wan endpoints also as `{ code, message }`. */
function mapHaryaiError(response: Response, payload: unknown, mode: "validate" | "execute"): ProviderRequestError {
  const record = optionalRecord(payload);
  const error = optionalRecord(record?.error) ?? record;
  const code = optionalString(error?.code);
  const message = optionalString(error?.message) ?? `HaryAI request failed with status ${response.status}`;
  const details = createProviderRetryDetails(payload, readRetryAfterSeconds(response.headers));
  const status = mode === "validate" && (response.status === 401 || response.status === 403) ? 400 : response.status;
  return new ProviderRequestError(status, code ? `${code}: ${message}` : message, details);
}
