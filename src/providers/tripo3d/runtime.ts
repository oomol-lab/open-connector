import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type {
  Tripo3dGenerationMode,
  Tripo3dGenerationSubmitInput,
  Tripo3dModel,
  Tripo3dQueueFamily,
  Tripo3dRemeshSubmitInput,
  Tripo3dSegmentSubmitInput,
} from "./contract.ts";

import {
  compactObject,
  optionalInteger,
  optionalRawString,
  optionalRecord,
  optionalString,
  requiredString,
} from "../../core/cast.ts";
import {
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import {
  collectTripo3dGenerationIssues,
  collectTripo3dRemeshIssues,
  collectTripo3dSegmentIssues,
  encodeTripo3dTaskId,
  parseTripo3dTaskId,
  resolveTripo3dGenerationMode,
  resolveTripo3dModel,
  tripo3dExportOrientations,
  tripo3dGenerationModes,
  tripo3dGeometryQualities,
  tripo3dModels,
  tripo3dOrientations,
  tripo3dTextureAlignments,
  tripo3dTextureQualities,
  tripo3dTextureVersions,
} from "./contract.ts";

export const tripo3dApiBaseUrl = "https://queue.fal.run/tripo3d";
const falPricingValidateUrl = "https://api.fal.ai/v1/models/pricing?endpoint_id=tripo3d%2Fh3.5%2Ftext-to-3d";

type RequestPhase = "validate" | "submit" | "get";

const generationEndpointByModelMode: Record<Tripo3dModel, Partial<Record<Tripo3dGenerationMode, string>>> = {
  "h3.5": {
    text_to_3d: "/h3.5/text-to-3d",
    image_to_3d: "/h3.5/image-to-3d",
    multiview_to_3d: "/h3.5/multiview-to-3d",
  },
  "p2": {
    text_to_3d: "/p2/text-to-3d",
    image_to_3d: "/p2/image-to-3d",
  },
};

interface HttpJsonResult {
  response: Response;
  payload: unknown;
}

interface NormalizedModelFile {
  url: string;
  contentType?: string;
  fileName?: string;
  fileSize?: number;
}

export const tripo3dActionHandlers: ProviderActionHandlers<"tripo3d", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async submit_3d_generation(input, context): Promise<unknown> {
    const request = buildTripo3dGenerationSubmitRequest(input);
    return submitTripo3dRequest(request, context);
  },

  async submit_remesh(input, context): Promise<unknown> {
    const request = buildTripo3dRemeshSubmitRequest(input);
    return submitTripo3dRequest(request, context);
  },

  async submit_mesh_segmentation(input, context): Promise<unknown> {
    const request = buildTripo3dSegmentSubmitRequest(input);
    return submitTripo3dRequest(request, context);
  },

  async get_3d_task(input, context): Promise<unknown> {
    const taskId = requiredInputString(input.taskId, "taskId");
    const parsed = parseTripo3dTaskId(taskId);
    if (!parsed) {
      throw providerInputError("taskId must be a valid Tripo3D handle prefixed with h3.5:, p2:, or tripo:");
    }

    // Queue status and result endpoints live under the 2-segment app prefix (`h3.5`, `p2`, `tripo`).
    const queuePrefix = `${tripo3dApiBaseUrl}/${parsed.family}/requests/${encodeURIComponent(parsed.requestId)}`;
    const statusResult = await requestFalJson(
      context.apiKey,
      context.fetcher,
      context.signal,
      "GET",
      `${queuePrefix}/status`,
    );
    if (!statusResult.response.ok) {
      throwTripo3dHttpError(statusResult.response, statusResult.payload, "get");
    }

    const statusRecord = requiredResponseRecord(statusResult.payload, "status response");
    const status = requiredString(statusRecord.status, "status", providerResponseError);
    if (status === "IN_QUEUE" || status === "IN_PROGRESS") {
      return compactObject({
        taskId,
        state: "processing",
        queuePosition: optionalInteger(statusRecord.queue_position),
      });
    }
    if (status !== "COMPLETED") {
      throw providerResponseError(`Tripo3D returned an unknown task status: ${status}`);
    }

    const statusError = optionalString(statusRecord.error);
    const statusErrorType = optionalString(statusRecord.error_type);

    const finalResult = await requestFalJson(context.apiKey, context.fetcher, context.signal, "GET", queuePrefix);

    if (finalResult.response.ok) {
      const record = requiredResponseRecord(finalResult.payload, "result response");
      return compactObject({
        taskId,
        state: "succeeded",
        modelMesh: normalizeRequiredModelFile(record.model_mesh, "model_mesh"),
        modelUrls: normalizeModelUrls(record.model_urls),
        renderedImage: normalizeOptionalModelFile(record.rendered_image),
        tripoTaskId: optionalString(record.task_id),
        partNames: normalizePartNames(record.part_names),
      });
    }

    if (
      finalResult.response.status === 400 ||
      finalResult.response.status === 422 ||
      (finalResult.response.status === 500 &&
        (hasFalTerminalFailureSignal(finalResult.response, finalResult.payload) || statusError !== undefined))
    ) {
      const extracted = extractFalError(finalResult.response, finalResult.payload, statusError);
      return {
        taskId,
        state: "failed",
        error: compactObject({
          code: extracted.code ?? statusErrorType,
          message: extracted.message,
        }),
      };
    }

    if (statusError !== undefined && finalResult.response.status === 404) {
      return {
        taskId,
        state: "failed",
        error: compactObject({
          code: statusErrorType,
          message: statusError,
        }),
      };
    }

    throwTripo3dHttpError(finalResult.response, finalResult.payload, "get");
  },
};

async function submitTripo3dRequest(
  request: { queueFamily: Tripo3dQueueFamily; endpoint: string; body: Record<string, unknown> },
  context: ApiKeyProviderContext,
): Promise<{ taskId: string }> {
  const { response, payload } = await requestFalJson(
    context.apiKey,
    context.fetcher,
    context.signal,
    "POST",
    `${tripo3dApiBaseUrl}${request.endpoint}`,
    request.body,
  );
  if (!response.ok) {
    throwTripo3dHttpError(response, payload, "submit");
  }
  const record = requiredResponseRecord(payload, "submit response");
  const requestId = requiredString(record.request_id, "request_id", providerResponseError);
  return {
    taskId: encodeTripo3dTaskId(request.queueFamily, requestId),
  };
}

/**
 * Validate the user's fal.ai API key via an authenticated pricing lookup.
 */
export async function validateTripo3dCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const { response, payload } = await requestFalJson(apiKey, fetcher, signal, "GET", falPricingValidateUrl);
  if (!response.ok) {
    throwTripo3dHttpError(response, payload, "validate");
  }

  const record = requiredResponseRecord(payload, "pricing response");
  if (!Array.isArray(record.prices)) {
    throw providerResponseError("fal.ai pricing validation returned an unexpected payload");
  }

  return {
    profile: {
      accountId: "tripo3d:api_key",
      displayName: "fal.ai API Key (Tripo3D)",
    },
    metadata: { apiBaseUrl: tripo3dApiBaseUrl },
  };
}

function readOptionalEnum<const TValue extends string>(
  value: unknown,
  fieldName: string,
  allowed: readonly TValue[],
): TValue | undefined {
  if (value === undefined) return undefined;
  const text = optionalString(value);
  const matched = text ? allowed.find((item) => item === text) : undefined;
  if (!matched) {
    throw providerInputError(`${fieldName} must be one of: ${allowed.join(", ")}`);
  }
  return matched;
}

function readOptionalUrlString(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  const text = optionalRawString(value);
  if (text === undefined) {
    throw providerInputError(`${fieldName} must be a valid http(s) URL`);
  }
  return text;
}

function readOptionalStringArray(value: unknown, fieldName: string, itemErrorMessage: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw providerInputError(`${fieldName} must be an array`);
  }
  return value.map((item, index) => {
    const text = optionalRawString(item);
    if (text === undefined) {
      throw providerInputError(`${fieldName}[${index}] ${itemErrorMessage}`);
    }
    return text;
  });
}

function readOptionalText(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  const text = optionalRawString(value);
  if (text === undefined) {
    throw providerInputError(`${fieldName} must be a string`);
  }
  return text;
}

function readOptionalBooleanStrict(value: unknown, fieldName: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw providerInputError(`${fieldName} must be a boolean`);
  }
  return value;
}

function readOptionalIntegerStrict(value: unknown, fieldName: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = optionalInteger(value);
  if (parsed === undefined) {
    throw providerInputError(`${fieldName} must be an integer`);
  }
  return parsed;
}

function buildTripo3dGenerationSubmitRequest(rawInput: Record<string, unknown>): {
  queueFamily: Tripo3dQueueFamily;
  endpoint: string;
  body: Record<string, unknown>;
} {
  const normalized: Tripo3dGenerationSubmitInput = {
    model: readOptionalEnum(rawInput.model, "model", tripo3dModels),
    mode: readOptionalEnum(rawInput.mode, "mode", tripo3dGenerationModes),
    prompt: readOptionalText(rawInput.prompt, "prompt"),
    negativePrompt: readOptionalText(rawInput.negativePrompt, "negativePrompt"),
    imageUrl: readOptionalUrlString(rawInput.imageUrl, "imageUrl"),
    imageUrls: readOptionalStringArray(rawInput.imageUrls, "imageUrls", "must be a valid http(s) URL"),
    faceLimit: readOptionalIntegerStrict(rawInput.faceLimit, "faceLimit"),
    texture: readOptionalBooleanStrict(rawInput.texture, "texture"),
    pbr: readOptionalBooleanStrict(rawInput.pbr, "pbr"),
    textureQuality: readOptionalEnum(rawInput.textureQuality, "textureQuality", tripo3dTextureQualities),
    geometryQuality: readOptionalEnum(rawInput.geometryQuality, "geometryQuality", tripo3dGeometryQualities),
    textureAlignment: readOptionalEnum(rawInput.textureAlignment, "textureAlignment", tripo3dTextureAlignments),
    orientation: readOptionalEnum(rawInput.orientation, "orientation", tripo3dOrientations),
    autoSize: readOptionalBooleanStrict(rawInput.autoSize, "autoSize"),
    upscale: readOptionalBooleanStrict(rawInput.upscale, "upscale"),
    modelSeed: readOptionalIntegerStrict(rawInput.modelSeed, "modelSeed"),
    imageSeed: readOptionalIntegerStrict(rawInput.imageSeed, "imageSeed"),
    textureSeed: readOptionalIntegerStrict(rawInput.textureSeed, "textureSeed"),
    delight: readOptionalBooleanStrict(rawInput.delight, "delight"),
    quad: readOptionalBooleanStrict(rawInput.quad, "quad"),
    exportUv: readOptionalBooleanStrict(rawInput.exportUv, "exportUv"),
    exportOrientation: readOptionalEnum(rawInput.exportOrientation, "exportOrientation", tripo3dExportOrientations),
    textureVersion: readOptionalEnum(rawInput.textureVersion, "textureVersion", tripo3dTextureVersions),
    enableSafetyChecker: readOptionalBooleanStrict(rawInput.enableSafetyChecker, "enableSafetyChecker"),
  };

  const issues = collectTripo3dGenerationIssues(normalized);
  if (issues.length > 0) {
    throw providerInputError(issues[0]!.message);
  }

  const model = resolveTripo3dModel(normalized);
  const mode = resolveTripo3dGenerationMode(normalized);
  const endpoint = generationEndpointByModelMode[model][mode]!;
  const trimmedPrompt = normalized.prompt?.trim();
  const trimmedNegativePrompt = normalized.negativePrompt?.trim();

  if (model === "h3.5") {
    return {
      queueFamily: "h3.5",
      endpoint,
      body: compactObject({
        prompt: mode === "text_to_3d" ? trimmedPrompt : undefined,
        negative_prompt: mode === "text_to_3d" ? trimmedNegativePrompt : undefined,
        image_url: mode === "image_to_3d" ? normalized.imageUrl : undefined,
        image_urls: mode === "multiview_to_3d" ? normalized.imageUrls : undefined,
        face_limit: normalized.faceLimit,
        texture: normalized.texture,
        pbr: normalized.pbr,
        model_seed: normalized.modelSeed,
        image_seed: mode === "text_to_3d" ? normalized.imageSeed : undefined,
        texture_seed: normalized.textureSeed,
        texture_quality: normalized.textureQuality,
        geometry_quality: normalized.geometryQuality,
        texture_alignment: mode === "text_to_3d" ? undefined : normalized.textureAlignment,
        orientation: mode === "text_to_3d" ? undefined : normalized.orientation,
        auto_size: normalized.autoSize,
        upscale: normalized.upscale,
        enable_safety_checker: normalized.enableSafetyChecker,
      }),
    };
  }

  return {
    queueFamily: "p2",
    endpoint,
    body: compactObject({
      prompt: mode === "text_to_3d" ? trimmedPrompt : undefined,
      negative_prompt: mode === "text_to_3d" ? trimmedNegativePrompt : undefined,
      image_url: mode === "image_to_3d" ? normalized.imageUrl : undefined,
      face_limit: normalized.faceLimit,
      texture: normalized.texture,
      pbr: normalized.pbr,
      model_seed: normalized.modelSeed,
      image_seed: mode === "text_to_3d" ? normalized.imageSeed : undefined,
      texture_seed: normalized.textureSeed,
      texture_quality: normalized.textureQuality,
      texture_version: normalized.textureVersion,
      delight: normalized.delight,
      quad: normalized.quad,
      export_uv: normalized.exportUv,
      export_orientation: normalized.exportOrientation,
      auto_size: normalized.autoSize,
      enable_safety_checker: normalized.enableSafetyChecker,
    }),
  };
}

function buildTripo3dRemeshSubmitRequest(rawInput: Record<string, unknown>): {
  queueFamily: Tripo3dQueueFamily;
  endpoint: string;
  body: Record<string, unknown>;
} {
  const normalized: Tripo3dRemeshSubmitInput = {
    meshUrl: readOptionalUrlString(rawInput.meshUrl, "meshUrl"),
    quad: readOptionalBooleanStrict(rawInput.quad, "quad"),
    faceLimit: readOptionalIntegerStrict(rawInput.faceLimit, "faceLimit"),
    bake: readOptionalBooleanStrict(rawInput.bake, "bake"),
    partNames: readOptionalStringArray(rawInput.partNames, "partNames", "must be a non-empty string"),
  };

  const issues = collectTripo3dRemeshIssues(normalized);
  if (issues.length > 0) {
    throw providerInputError(issues[0]!.message);
  }

  return {
    queueFamily: "tripo",
    endpoint: "/tripo/remesh",
    body: compactObject({
      mesh_url: normalized.meshUrl,
      quad: normalized.quad,
      face_limit: normalized.faceLimit,
      bake: normalized.bake,
      part_names: normalized.partNames?.map((name) => name.trim()),
    }),
  };
}

function buildTripo3dSegmentSubmitRequest(rawInput: Record<string, unknown>): {
  queueFamily: Tripo3dQueueFamily;
  endpoint: string;
  body: Record<string, unknown>;
} {
  const normalized: Tripo3dSegmentSubmitInput = {
    meshUrl: readOptionalUrlString(rawInput.meshUrl, "meshUrl"),
  };

  const issues = collectTripo3dSegmentIssues(normalized);
  if (issues.length > 0) {
    throw providerInputError(issues[0]!.message);
  }

  return {
    queueFamily: "tripo",
    endpoint: "/tripo/segment",
    body: {
      mesh_url: normalized.meshUrl,
    },
  };
}

function normalizeOptionalModelFile(value: unknown): NormalizedModelFile | undefined {
  const record = optionalRecord(value);
  if (!record) return undefined;
  const url = optionalString(record.url);
  if (!url) return undefined;
  return {
    url,
    ...compactObject({
      contentType: optionalString(record.content_type),
      fileName: optionalString(record.file_name),
      fileSize: optionalInteger(record.file_size),
    }),
  };
}

function normalizeRequiredModelFile(value: unknown, label: string): NormalizedModelFile {
  const record = requiredResponseRecord(value, label);
  return {
    url: requiredString(record.url, `${label}.url`, providerResponseError),
    ...compactObject({
      contentType: optionalString(record.content_type),
      fileName: optionalString(record.file_name),
      fileSize: optionalInteger(record.file_size),
    }),
  };
}

function normalizeModelUrls(value: unknown) {
  const record = optionalRecord(value);
  if (!record) return undefined;
  const normalized = compactObject({
    glb: normalizeOptionalModelFile(record.glb),
    fbx: normalizeOptionalModelFile(record.fbx),
    baseModel: normalizeOptionalModelFile(record.base_model),
    pbrModel: normalizeOptionalModelFile(record.pbr_model),
  });
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function normalizePartNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map((item) => optionalString(item)).filter((item): item is string => item !== undefined);
  return items.length > 0 ? items : undefined;
}

async function requestFalJson(
  apiKey: string,
  fetcher: typeof fetch,
  parentSignal: AbortSignal | undefined,
  method: "GET" | "POST",
  url: string,
  body?: Record<string, unknown>,
): Promise<HttpJsonResult> {
  return runProviderRequest({ label: "Tripo3D", signal: parentSignal }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Key ${apiKey}`,
      "user-agent": providerUserAgent,
    });
    if (body !== undefined) {
      headers.set("content-type", "application/json");
    }

    const response = await fetcher(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
    const payload = response.ok
      ? await readProviderJsonBody(response, {
          emptyBody: undefined,
          invalidJsonMessage: "Tripo3D returned an invalid JSON response",
        })
      : await readProviderErrorBody(response, "Tripo3D", signal);
    return { response, payload };
  });
}

function formatFalDetail(detail: unknown): string | undefined {
  const detailText = optionalString(detail);
  if (detailText) return detailText;
  if (!Array.isArray(detail)) return undefined;

  const parts: string[] = [];
  for (const entry of detail) {
    const record = optionalRecord(entry);
    if (!record) continue;
    const message = optionalString(record.msg);
    if (!message) continue;
    const loc = Array.isArray(record.loc)
      ? record.loc
          .filter((part): part is string | number => typeof part === "string" || typeof part === "number")
          .join(".")
      : "";
    parts.push(loc ? `${loc}: ${message}` : message);
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

function extractFalError(
  response: Response,
  payload: unknown,
  fallbackMessage?: string,
): { code?: string; nestedErrorType?: string; message: string } {
  const record = optionalRecord(payload);
  const nestedError = optionalRecord(record?.error);
  const nestedErrorType = optionalString(nestedError?.type);
  const message =
    formatFalDetail(record?.detail) ??
    optionalString(nestedError?.message) ??
    optionalString(record?.error) ??
    optionalString(record?.message) ??
    optionalString(payload) ??
    fallbackMessage ??
    `Tripo3D request failed with HTTP ${response.status}`;
  const code =
    optionalString(record?.error_type) ?? nestedErrorType ?? optionalString(response.headers.get("x-fal-error-type"));

  return {
    code,
    nestedErrorType,
    message,
  };
}

function hasFalTerminalFailureSignal(response: Response, payload: unknown): boolean {
  if (optionalString(response.headers.get("x-fal-error-type"))) return true;
  if (response.headers.get("x-fal-billable-units")?.trim() === "0") return true;
  const record = optionalRecord(payload);
  if (!record) return false;
  return record.detail !== undefined || record.error_type !== undefined || record.error !== undefined;
}

function throwTripo3dHttpError(response: Response, payload: unknown, phase: RequestPhase): never {
  const status = response.status;
  const extracted = extractFalError(response, payload);

  if (phase === "validate" && (status === 401 || status === 403)) {
    throw providerInputError(extracted.message);
  }

  // Only treat 401 as credential failure when fal.ai explicitly identifies
  // `error.type === "authorization_error"`. Pass `"provider_error"` on all other
  // 401/403 responses so providerRequestErrorCode does not infer authorization_failed.
  if (status === 401 && extracted.nestedErrorType === "authorization_error") {
    throw new ProviderRequestError(401, extracted.message, undefined, "authorization_failed");
  }

  if (status === 429) {
    throw new ProviderRequestError(
      429,
      extracted.message,
      withRetryAfterSeconds(response, compactObject({ code: extracted.code, status })),
      "rate_limited",
    );
  }

  if (status === 404) {
    throw new ProviderRequestError(404, extracted.message, undefined, "invalid_input");
  }

  if (status === 400 || status === 422) {
    throw new ProviderRequestError(400, extracted.message, undefined, "invalid_input");
  }

  throw new ProviderRequestError(status >= 400 ? status : 502, extracted.message, undefined, "provider_error");
}
