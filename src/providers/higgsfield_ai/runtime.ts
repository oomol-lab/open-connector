import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { createHash } from "node:crypto";
import {
  compactObject,
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRecord,
  optionalString,
  positiveInteger,
} from "../../core/cast.ts";
import { hasPathTraversalSegment } from "../../core/request.ts";
import {
  encodeNonDotPathSegment,
  parseProviderJsonBodyText,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderTextBody,
  requiredInputNumber,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const higgsfieldAiApiBaseUrl = "https://api.higgsfield.ai";
const higgsfieldAiValidationRequestId = "validation";
const higgsfieldAiValidationPath = `/requests/${higgsfieldAiValidationRequestId}/status`;
const higgsfieldAiValidationNotFoundStatus = "request_not_found";
const higgsfieldAiDefaultImageModelId = "higgsfield-ai/soul/standard";
const higgsfieldAiSoulV2ModelId = "higgsfield-ai/soul/v2/standard";
const higgsfieldAiDefaultVideoModelId = "higgsfield-ai/dop/standard";
const higgsfieldAiCinemaStudioModelId = "higgsfield/cinema-studio/4.0";

type HiggsfieldAiRequestPhase = "validate" | "execute";
type HiggsfieldAiGenerationStatus = "queued" | "in_progress" | "nsfw" | "failed" | "completed" | "canceled";
type HiggsfieldAiSoulStyleVersion = "v1" | "v2";
type HiggsfieldAiCustomReferenceModelVersion = "v1" | "v2" | "cinema";
type HiggsfieldAiCustomReferenceStatus = "not_ready" | "queued" | "in_progress" | "completed" | "failed";

const generationStatusSet = new Set<string>(["queued", "in_progress", "nsfw", "failed", "completed", "canceled"]);
const soulStyleVersionSet = new Set<string>(["v1", "v2"]);
const customReferenceModelVersionSet = new Set<string>(["v1", "v2", "cinema"]);
const customReferenceStatusSet = new Set<string>(["not_ready", "queued", "in_progress", "completed", "failed"]);

export interface HiggsfieldAiContext extends ApiKeyProviderContext {
  apiSecret: string;
}

interface HiggsfieldAiRequestInput {
  context: HiggsfieldAiContext;
  method: string;
  path: string;
  phase?: HiggsfieldAiRequestPhase;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
}

interface HiggsfieldAiResponseResult {
  response: Response;
  payload: unknown;
}

interface HiggsfieldAiMediaAsset {
  url: string;
}

interface HiggsfieldAiGenerationRequestState {
  status: HiggsfieldAiGenerationStatus;
  requestId: string;
  statusUrl: string | null;
  cancelUrl: string | null;
  expiresAt: string | null;
  expiresAfter: number | null;
  images: HiggsfieldAiMediaAsset[];
  video: HiggsfieldAiMediaAsset | null;
  audio: HiggsfieldAiMediaAsset | null;
  audios: HiggsfieldAiMediaAsset[];
  error: string | null;
  raw: Record<string, unknown>;
}

interface HiggsfieldAiSoulStyle {
  id: string;
  name: string;
  description: string | null;
  previewUrl: string | null;
}

interface HiggsfieldAiCameraMotion {
  id: string;
  name: string;
  description: string | null;
  previewUrl: string | null;
  startEndFrame: boolean | null;
}

interface HiggsfieldAiCustomReference {
  id: string;
  name: string;
  modelVersion: string | null;
  status: HiggsfieldAiCustomReferenceStatus;
  thumbnailUrl: string | null;
  createdAt: string | null;
  inProgressAt: string | null;
  failReason: string | null;
  raw: Record<string, unknown>;
}

interface HiggsfieldAiCustomReferenceList {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  items: HiggsfieldAiCustomReference[];
}

export const higgsfieldAiActionHandlers: ProviderActionHandlers<
  "higgsfield_ai",
  ProviderRuntimeHandler<HiggsfieldAiContext>
> = {
  submit_image_generation(input, context) {
    const explicitModelId = normalizeModelId(input.modelId);
    const customReferenceId = optionalString(input.customReferenceId);
    const rawArguments = readArgumentsObject(input.arguments);
    const hasCustomReference =
      customReferenceId !== undefined || optionalString(rawArguments.custom_reference_id) !== undefined;
    if (hasCustomReference && explicitModelId === undefined) {
      throw providerInputError(
        "modelId is required when customReferenceId is provided (use higgsfield-ai/soul/standard for v1, higgsfield-ai/soul/v2/standard for v2, or higgsfield-ai/soul/cinema for cinema)",
      );
    }

    const resolvedModelId = explicitModelId ?? higgsfieldAiDefaultImageModelId;
    const batchSize = optionalInteger(input.batchSize);
    const effectiveBatchSize = batchSize ?? optionalInteger(rawArguments.batch_size);
    if (
      resolvedModelId.startsWith("higgsfield-ai/soul/") &&
      effectiveBatchSize !== undefined &&
      effectiveBatchSize !== 1 &&
      effectiveBatchSize !== 4
    ) {
      throw providerInputError("batchSize must be 1 or 4 for Higgsfield Soul models");
    }

    return submitGenerationRequest(input, context, {
      modelId: resolvedModelId,
      rawArguments,
      baseBody: {
        prompt: requiredInputString(input.prompt, "prompt"),
        aspect_ratio: optionalString(input.aspectRatio),
        resolution: optionalString(input.resolution),
        enhance_prompt: optionalBoolean(input.enhancePrompt),
        style_id: optionalString(input.styleId),
        style_strength: optionalNumber(input.styleStrength),
        custom_reference_id: customReferenceId,
        custom_reference_strength: optionalNumber(input.customReferenceStrength),
        image_reference_url: optionalString(input.imageReferenceUrl),
        batch_size: batchSize,
        seed: optionalInteger(input.seed),
        camera_fixed: optionalBoolean(input.cameraFixed),
      },
    });
  },
  submit_video_generation(input, context) {
    const resolvedModelId = normalizeModelId(input.modelId) ?? higgsfieldAiDefaultVideoModelId;
    const rawArguments = readArgumentsObject(input.arguments);
    const imageUrl = optionalString(input.imageUrl);
    const imageUrls = readOptionalUrlArray(input.imageUrls, "imageUrls");
    const isCinemaStudio = resolvedModelId === higgsfieldAiCinemaStudioModelId;
    const normalizedImageUrls =
      isCinemaStudio && imageUrl !== undefined
        ? [imageUrl, ...(imageUrls ?? []).filter((url) => url !== imageUrl)]
        : imageUrls;

    return submitGenerationRequest(input, context, {
      modelId: resolvedModelId,
      rawArguments,
      baseBody: {
        prompt: requiredInputString(input.prompt, "prompt"),
        image_url: isCinemaStudio ? undefined : imageUrl,
        image_urls: normalizedImageUrls,
        duration: optionalInteger(input.duration),
        aspect_ratio: optionalString(input.aspectRatio),
        resolution: optionalString(input.resolution),
        motions: readOptionalMotions(input.motions),
        camera_movement: optionalString(input.cameraMovement),
        generate_audio: optionalBoolean(input.generateAudio),
        enhance_prompt: optionalBoolean(input.enhancePrompt),
        seed: optionalInteger(input.seed),
      },
    });
  },
  async get_request_status(input, context): Promise<HiggsfieldAiGenerationRequestState> {
    const requestId = requiredInputString(input.requestId, "requestId");
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "GET",
      path: `/requests/${encodeNonDotPathSegment(requestId)}/status`,
      phase: "execute",
    });
    return normalizeGenerationResponse(payload);
  },
  async cancel_request(input, context): Promise<{ requestId: string; accepted: boolean }> {
    const requestId = requiredInputString(input.requestId, "requestId");
    const { response } = await requestHiggsfieldAi({
      context,
      method: "POST",
      path: `/requests/${encodeNonDotPathSegment(requestId)}/cancel`,
      phase: "execute",
    });
    return {
      requestId,
      accepted: response.status === 202 || response.ok,
    };
  },
  async delete_request_data(input, context): Promise<{ requestId: string; status: string }> {
    const requestId = requiredInputString(input.requestId, "requestId");
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "DELETE",
      path: `/requests/${encodeNonDotPathSegment(requestId)}`,
      phase: "execute",
    });
    const record = optionalRecord(payload);
    return {
      requestId: optionalString(record?.request_id) ?? requestId,
      status: optionalString(record?.status) ?? "deleted",
    };
  },
  async list_soul_styles(
    input,
    context,
  ): Promise<{ modelVersion: HiggsfieldAiSoulStyleVersion; modelId: string; styles: HiggsfieldAiSoulStyle[] }> {
    const modelVersion = readSoulStyleVersion(input.modelVersion);
    const path = modelVersion === "v1" ? "/v1/text2image/soul-styles" : "/v1/text2image/soul-styles/v2";
    const modelId = modelVersion === "v1" ? higgsfieldAiDefaultImageModelId : higgsfieldAiSoulV2ModelId;
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "GET",
      path,
      phase: "execute",
    });
    const rawItems = extractArrayEnvelope(payload, "styles", "Higgsfield AI soul styles response");
    return {
      modelVersion,
      modelId,
      styles: rawItems.map(normalizeSoulStyle),
    };
  },
  async list_motions(_input, context): Promise<{ motions: HiggsfieldAiCameraMotion[] }> {
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "GET",
      path: "/v1/motions",
      phase: "execute",
    });
    const rawItems = extractArrayEnvelope(payload, "motions", "Higgsfield AI motions response");
    return {
      motions: rawItems.map(normalizeCameraMotion),
    };
  },
  async create_custom_reference(input, context): Promise<HiggsfieldAiCustomReference> {
    const name = requiredInputString(input.name, "name");
    const imageUrls = readRequiredUrlArray(input.imageUrls, "imageUrls", { minItems: 1, maxItems: 100 });
    const modelVersion = readOptionalCustomReferenceModelVersion(input.modelVersion);
    const body = compactObject({
      name,
      input_images: imageUrls.map((url) => ({ type: "image_url", image_url: url })),
      model_version: modelVersion,
    });
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "POST",
      path: "/v1/custom-references",
      body,
      phase: "execute",
    });
    return normalizeCustomReference(payload);
  },
  async list_custom_references(input, context): Promise<HiggsfieldAiCustomReferenceList> {
    const page = input.page === undefined ? undefined : positiveInteger(input.page, "page", providerInputError);
    const pageSize =
      input.pageSize === undefined ? undefined : positiveInteger(input.pageSize, "pageSize", providerInputError);
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "GET",
      path: "/v1/custom-references/list",
      query: compactObject({
        page,
        page_size: pageSize,
      }),
      phase: "execute",
    });
    return normalizeCustomReferenceList(payload, page, pageSize);
  },
  async get_custom_reference(input, context): Promise<HiggsfieldAiCustomReference> {
    const referenceId = requiredInputString(input.referenceId, "referenceId");
    const { payload } = await requestHiggsfieldAi({
      context,
      method: "GET",
      path: `/v1/custom-references/${encodeNonDotPathSegment(referenceId)}`,
      phase: "execute",
    });
    return normalizeCustomReference(payload);
  },
  async delete_custom_reference(input, context): Promise<{ referenceId: string; deleted: boolean }> {
    const referenceId = requiredInputString(input.referenceId, "referenceId");
    const { response, payload } = await requestHiggsfieldAi({
      context,
      method: "DELETE",
      path: `/v1/custom-references/${encodeNonDotPathSegment(referenceId)}`,
      phase: "execute",
    });
    return {
      referenceId,
      deleted: optionalBoolean(optionalRecord(payload)?.deleted) ?? response.ok,
    };
  },
};

export async function validateHiggsfieldAiCredential(
  apiKey: string,
  apiSecret: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const { payload } = await requestHiggsfieldAi({
    context: { apiKey, apiSecret, fetcher, signal },
    method: "GET",
    path: higgsfieldAiValidationPath,
    phase: "validate",
  });
  const status = optionalString(optionalRecord(payload)?.status) ?? higgsfieldAiValidationNotFoundStatus;

  return {
    profile: {
      accountId: `higgsfield_ai:api_key:${createHash("sha256").update(apiKey).digest("hex").slice(0, 16)}`,
      displayName: "Higgsfield AI API Key",
    },
    metadata: {
      apiBaseUrl: higgsfieldAiApiBaseUrl,
      validationEndpoint: higgsfieldAiValidationPath,
      validationStatus: status,
    },
  };
}

async function submitGenerationRequest(
  input: Record<string, unknown>,
  context: HiggsfieldAiContext,
  options: {
    modelId: string;
    rawArguments: Record<string, unknown>;
    baseBody: Record<string, unknown>;
  },
): Promise<HiggsfieldAiGenerationRequestState> {
  const body = {
    ...options.rawArguments,
    ...compactObject(options.baseBody),
  };
  const query = compactObject({
    hf_webhook: optionalString(input.webhookUrl),
  });
  const idempotencyKey = readOptionalIdempotencyKey(input.idempotencyKey);
  const { payload } = await requestHiggsfieldAi({
    context,
    method: "POST",
    path: `/${options.modelId}`,
    query,
    body,
    idempotencyKey,
    phase: "execute",
  });
  return normalizeGenerationResponse(payload);
}

async function requestHiggsfieldAi(input: HiggsfieldAiRequestInput): Promise<HiggsfieldAiResponseResult> {
  const url = buildHiggsfieldAiUrl(input.path, input.query);
  const headers = buildHiggsfieldAiHeaders(input.context, {
    hasBody: input.body !== undefined,
    idempotencyKey: input.idempotencyKey,
  });
  const body = input.body !== undefined ? JSON.stringify(input.body) : undefined;
  return runProviderRequest({ signal: input.context.signal, label: "Higgsfield AI" }, async (signal) => {
    const response = await input.context.fetcher(url, {
      method: input.method,
      headers,
      body,
      signal,
    });
    const text = response.ok
      ? await readProviderTextBody(response, "Higgsfield AI response", undefined, signal)
      : await readProviderErrorTextBody(response, "Higgsfield AI error response", signal);
    const payload = parseProviderJsonBodyText(text, {
      emptyBody: null,
      invalidJsonMessage: "Higgsfield AI returned a non-JSON response",
      invalidJsonFallback: response.ok ? undefined : (raw) => raw,
    });
    handleHiggsfieldAiError(response, payload, input.phase ?? "execute");
    return { response, payload };
  });
}

function buildHiggsfieldAiUrl(path: string, query?: Record<string, unknown>): URL {
  if (path.startsWith("//")) {
    throw providerInputError("Higgsfield AI path must stay on the API host");
  }
  const url = new URL(path, higgsfieldAiApiBaseUrl);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

function buildHiggsfieldAiHeaders(
  context: HiggsfieldAiContext,
  options: { hasBody: boolean; idempotencyKey?: string },
): Record<string, string> {
  const headers: Record<string, string> = {
    "accept": "application/json",
    "authorization": `Key ${context.apiKey}:${context.apiSecret}`,
    "user-agent": providerUserAgent,
  };
  if (options.hasBody) {
    headers["content-type"] = "application/json";
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  return headers;
}

function normalizeModelId(value: unknown): string | undefined {
  const modelId = optionalString(value);
  if (modelId === undefined) return undefined;
  if (
    modelId.startsWith("/") ||
    modelId.includes("://") ||
    modelId.includes("\\") ||
    modelId.includes("?") ||
    modelId.includes("#") ||
    hasPathTraversalSegment(modelId)
  ) {
    throw providerInputError("modelId must be a Higgsfield model path");
  }
  return modelId;
}

function handleHiggsfieldAiError(response: Response, payload: unknown, phase: HiggsfieldAiRequestPhase): void {
  if (response.ok) return;
  if (phase === "validate" && response.status === 404) return;
  const message = readErrorMessage(payload) ?? optionalString(response.statusText) ?? "Higgsfield AI request failed";
  const details = withRetryAfterSeconds(response, payload);
  if (response.status === 401) {
    throw new ProviderRequestError(phase === "validate" ? 400 : 401, message, details);
  }
  if (response.status === 403) {
    throw new ProviderRequestError(403, message, details);
  }
  if (response.status === 400 || response.status === 404 || response.status === 422) {
    throw new ProviderRequestError(400, message, details);
  }
  if (response.status === 409) {
    throw new ProviderRequestError(409, message, details);
  }
  if (response.status === 429) {
    throw new ProviderRequestError(429, message, details);
  }
  throw new ProviderRequestError(response.status >= 500 ? 502 : response.status, message, details);
}

function readErrorMessage(payload: unknown): string | undefined {
  const direct = optionalString(payload);
  if (direct) return direct;
  const record = optionalRecord(payload);
  if (!record) return undefined;
  const detailMessage = readFastApiDetail(record.detail);
  if (detailMessage) return detailMessage;
  return (
    optionalString(record.error) ??
    optionalString(record.message) ??
    optionalString(optionalRecord(record.error)?.message)
  );
}

function readFastApiDetail(detail: unknown): string | undefined {
  const text = optionalString(detail);
  if (text) return text;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        const directItem = optionalString(item);
        if (directItem) return directItem;
        const entry = optionalRecord(item);
        if (!entry) return undefined;
        const msg = optionalString(entry.msg) ?? optionalString(entry.message);
        if (!msg) return undefined;
        const loc = looseArray(entry.loc)
          .filter((part): part is string | number => typeof part === "string" || typeof part === "number")
          .join(".");
        return loc ? `${loc}: ${msg}` : msg;
      })
      .filter((part): part is string => part !== undefined);
    if (messages.length > 0) return messages.join("; ");
  }
  return optionalString(optionalRecord(detail)?.message);
}

function normalizeGenerationResponse(payload: unknown): HiggsfieldAiGenerationRequestState {
  const record = requiredResponseRecord(payload, "Higgsfield AI response");
  return {
    status: readGenerationStatus(record.status),
    requestId: readResponseString(record.request_id, "request_id"),
    statusUrl: optionalString(record.status_url) ?? null,
    cancelUrl: optionalString(record.cancel_url) ?? null,
    expiresAt: optionalString(record.expires_at) ?? null,
    expiresAfter: optionalInteger(record.expires_after) ?? null,
    images: readMediaAssets(record.images, "images.url"),
    video: readMediaAsset(record.video, "video.url"),
    audio: readMediaAsset(record.audio, "audio.url"),
    audios: readMediaAssets(record.audios, "audios.url"),
    error: readErrorMessage(record) ?? null,
    raw: record,
  };
}

function normalizeSoulStyle(item: unknown): HiggsfieldAiSoulStyle {
  const record = requiredResponseRecord(item, "Higgsfield AI soul style");
  return {
    id: readResponseString(record.id, "style.id"),
    name: readResponseString(record.name, "style.name"),
    description: optionalString(record.description) ?? null,
    previewUrl: optionalString(record.preview_url) ?? null,
  };
}

function normalizeCameraMotion(item: unknown): HiggsfieldAiCameraMotion {
  const record = requiredResponseRecord(item, "Higgsfield AI motion");
  return {
    id: readResponseString(record.id, "motion.id"),
    name: readResponseString(record.name, "motion.name"),
    description: optionalString(record.description) ?? null,
    previewUrl: optionalString(record.preview_url) ?? null,
    startEndFrame: optionalBoolean(record.start_end_frame) ?? null,
  };
}

function normalizeCustomReference(payload: unknown): HiggsfieldAiCustomReference {
  const record = requiredResponseRecord(payload, "Higgsfield AI custom reference");
  return {
    id: readResponseString(record.id ?? record.reference_id, "id"),
    name: readResponseString(record.name, "name"),
    modelVersion: optionalString(record.model_version) ?? null,
    status: readCustomReferenceStatus(record.status),
    thumbnailUrl: optionalString(record.thumbnail_url) ?? optionalString(record.preview_url) ?? null,
    createdAt: optionalString(record.created_at) ?? null,
    inProgressAt: optionalString(record.in_progress_at) ?? null,
    failReason: optionalString(record.fail_reason) ?? null,
    raw: record,
  };
}

function normalizeCustomReferenceList(
  payload: unknown,
  fallbackPage?: number,
  fallbackPageSize?: number,
): HiggsfieldAiCustomReferenceList {
  const record = requiredResponseRecord(payload, "Higgsfield AI custom references response");
  const items = looseArray(record.items).map(normalizeCustomReference);
  const total = optionalInteger(record.total) ?? items.length;
  const page = optionalInteger(record.page) ?? fallbackPage ?? 1;
  const pageSize = optionalInteger(record.page_size) ?? fallbackPageSize ?? Math.max(items.length, 1);
  const totalPages = optionalInteger(record.total_pages) ?? (total === 0 ? 0 : Math.ceil(total / pageSize));
  return {
    total,
    page,
    pageSize,
    totalPages,
    items,
  };
}

function extractArrayEnvelope(payload: unknown, primaryKey: string, label: string): unknown[] {
  if (Array.isArray(payload)) return payload;
  const record = optionalRecord(payload);
  const candidate = record?.[primaryKey] ?? record?.items ?? record?.data;
  if (Array.isArray(candidate)) return candidate;
  throw providerResponseError(`${label} must be an array`);
}

function readGenerationStatus(value: unknown): HiggsfieldAiGenerationStatus {
  const status = readResponseString(value, "status");
  if (!generationStatusSet.has(status)) {
    throw providerResponseError(`unknown Higgsfield AI status: ${status}`);
  }
  return status as HiggsfieldAiGenerationStatus;
}

function readCustomReferenceStatus(value: unknown): HiggsfieldAiCustomReferenceStatus {
  const status = readResponseString(value, "status");
  if (!customReferenceStatusSet.has(status)) {
    throw providerResponseError(`unknown Higgsfield AI custom reference status: ${status}`);
  }
  return status as HiggsfieldAiCustomReferenceStatus;
}

function readOptionalIdempotencyKey(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 255) {
    throw providerInputError("idempotencyKey must be 1 to 255 visible ASCII characters");
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x21 || code > 0x7e) {
      throw providerInputError("idempotencyKey must contain only visible ASCII characters");
    }
  }
  return value;
}

function readSoulStyleVersion(value: unknown): HiggsfieldAiSoulStyleVersion {
  if (value === undefined) return "v1";
  const version = optionalString(value);
  if (!version || !soulStyleVersionSet.has(version)) {
    throw providerInputError('modelVersion must be "v1" or "v2"');
  }
  return version as HiggsfieldAiSoulStyleVersion;
}

function readOptionalCustomReferenceModelVersion(value: unknown): HiggsfieldAiCustomReferenceModelVersion | undefined {
  if (value === undefined) return undefined;
  const version = optionalString(value);
  if (!version || !customReferenceModelVersionSet.has(version)) {
    throw providerInputError('modelVersion must be "v1", "v2", or "cinema"');
  }
  return version as HiggsfieldAiCustomReferenceModelVersion;
}

function readMediaAssets(value: unknown, field: string): HiggsfieldAiMediaAsset[] {
  return looseArray(value)
    .map((item) => optionalRecord(item))
    .filter((item): item is Record<string, unknown> => item !== undefined)
    .map((item) => ({
      url: readResponseString(item.url, field),
    }));
}

function readMediaAsset(value: unknown, field: string): HiggsfieldAiMediaAsset | null {
  const record = optionalRecord(value);
  if (!record) return null;
  return {
    url: readResponseString(record.url, field),
  };
}

function readArgumentsObject(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  const record = optionalRecord(value);
  if (!record) {
    throw providerInputError("arguments must be an object");
  }
  return record;
}

function readOptionalUrlArray(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined) return undefined;
  return readRequiredUrlArray(value, fieldName, { minItems: 1 });
}

function readRequiredUrlArray(
  value: unknown,
  fieldName: string,
  bounds: { minItems: number; maxItems?: number },
): string[] {
  if (!Array.isArray(value)) {
    throw providerInputError(`${fieldName} must be an array of URLs`);
  }
  if (value.length < bounds.minItems) {
    throw providerInputError(`${fieldName} must contain at least ${bounds.minItems} item(s)`);
  }
  if (bounds.maxItems !== undefined && value.length > bounds.maxItems) {
    throw providerInputError(`${fieldName} must contain at most ${bounds.maxItems} items`);
  }
  return value.map((item, index) => requiredInputString(item, `${fieldName}[${index}]`));
}

function readOptionalMotions(value: unknown): Array<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw providerInputError("motions must be a non-empty array");
  }
  return value.map((item, index) => {
    const record = optionalRecord(item);
    if (!record) {
      throw providerInputError(`motions[${index}] must be an object`);
    }
    return compactObject({
      id: requiredInputString(record.id, `motions[${index}].id`),
      strength:
        record.strength === undefined ? undefined : requiredInputNumber(record.strength, `motions[${index}].strength`),
    });
  });
}

function readResponseString(value: unknown, field: string): string {
  const text = optionalString(value);
  if (!text) {
    throw providerResponseError(`Higgsfield AI ${field} must be a non-empty string`);
  }
  return text;
}
