import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { GeminiOmniFlashMode, GeminiOmniFlashSubmitInput } from "./contract.ts";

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
  collectGeminiOmniFlashSubmitIssues,
  geminiOmniFlashAspectRatios,
  geminiOmniFlashModes,
  geminiOmniFlashResolutions,
  resolveGeminiOmniFlashMode,
} from "./contract.ts";

export const geminiOmniFlashApiBaseUrl = "https://queue.fal.run/google/gemini-omni-flash";
const falPricingValidateUrl =
  "https://api.fal.ai/v1/models/pricing?endpoint_id=google%2Fgemini-omni-flash%2Fv1.2%2Ftext-to-video";

type RequestPhase = "validate" | "submit" | "get";

const endpointPathByMode: Record<GeminiOmniFlashMode, string> = {
  text_to_video: "/v1.2/text-to-video",
  image_to_video: "/v1.2/image-to-video",
  reference_to_video: "/v1.2/reference-to-video",
  edit: "/v1.2/edit",
  extend: "/v1.2/extend",
  upscale: "/v1.2/upscale",
};

interface HttpJsonResult {
  response: Response;
  payload: unknown;
}

export const geminiOmniFlashActionHandlers: ProviderActionHandlers<
  "gemini_omni_flash",
  ProviderRuntimeHandler<ApiKeyProviderContext>
> = {
  async submit_video_generation(input, context): Promise<unknown> {
    const request = buildGeminiOmniFlashSubmitRequest(input);
    const { response, payload } = await requestFalJson(
      context.apiKey,
      context.fetcher,
      context.signal,
      "POST",
      `${geminiOmniFlashApiBaseUrl}${request.endpoint}`,
      request.body,
    );
    if (!response.ok) {
      throwGeminiOmniFlashHttpError(response, payload, "submit");
    }
    const record = requiredResponseRecord(payload, "submit response");
    return {
      taskId: requiredString(record.request_id, "request_id", providerResponseError),
    };
  },

  async get_video_generation(input, context): Promise<unknown> {
    const taskId = requiredInputString(input.taskId, "taskId");
    const encodedTaskId = encodeURIComponent(taskId);
    const statusResult = await requestFalJson(
      context.apiKey,
      context.fetcher,
      context.signal,
      "GET",
      `${geminiOmniFlashApiBaseUrl}/requests/${encodedTaskId}/status`,
    );
    if (!statusResult.response.ok) {
      throwGeminiOmniFlashHttpError(statusResult.response, statusResult.payload, "get");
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
      throw providerResponseError(`Gemini Omni Flash returned an unknown task status: ${status}`);
    }

    const statusError = optionalString(statusRecord.error);
    if (statusError) {
      return {
        taskId,
        state: "failed",
        error: compactObject({
          code: optionalString(statusRecord.error_type),
          message: statusError,
        }),
      };
    }

    const finalResult = await requestFalJson(
      context.apiKey,
      context.fetcher,
      context.signal,
      "GET",
      `${geminiOmniFlashApiBaseUrl}/requests/${encodedTaskId}`,
    );

    if (finalResult.response.ok) {
      const record = requiredResponseRecord(finalResult.payload, "result response");
      const video = requiredResponseRecord(record.video, "video");
      return compactObject({
        taskId,
        state: "succeeded",
        videoUrl: requiredString(video.url, "video.url", providerResponseError),
        contentType: optionalString(video.content_type),
        fileName: optionalString(video.file_name),
        fileSize: optionalInteger(video.file_size),
      });
    }

    if (
      finalResult.response.status === 400 ||
      finalResult.response.status === 422 ||
      (finalResult.response.status === 500 && hasFalTerminalFailureSignal(finalResult.response, finalResult.payload))
    ) {
      const extracted = extractFalError(finalResult.response, finalResult.payload);
      return {
        taskId,
        state: "failed",
        error: compactObject({
          code: extracted.code,
          message: extracted.message,
        }),
      };
    }

    throwGeminiOmniFlashHttpError(finalResult.response, finalResult.payload, "get");
  },
};

/**
 * Validate the user's fal.ai API key via an authenticated pricing lookup.
 */
export async function validateGeminiOmniFlashCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const { response, payload } = await requestFalJson(apiKey, fetcher, signal, "GET", falPricingValidateUrl);
  if (!response.ok) {
    throwGeminiOmniFlashHttpError(response, payload, "validate");
  }

  const record = requiredResponseRecord(payload, "pricing response");
  if (!Array.isArray(record.prices)) {
    throw providerResponseError("fal.ai pricing validation returned an unexpected payload");
  }

  return {
    profile: {
      accountId: "gemini_omni_flash:api_key",
      displayName: "fal.ai API Key (Gemini Omni Flash)",
    },
    metadata: { apiBaseUrl: geminiOmniFlashApiBaseUrl },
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

function readOptionalUrlArray(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw providerInputError(`${fieldName} must be an array of http(s) URLs`);
  }
  return value.map((item, index) => {
    const text = optionalRawString(item);
    if (text === undefined) {
      throw providerInputError(`${fieldName}[${index}] must be a valid http(s) URL`);
    }
    return text;
  });
}

function readOptionalPrompt(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const text = optionalRawString(value);
  if (text === undefined) {
    throw providerInputError("prompt must be a string");
  }
  return text;
}

function readOptionalDuration(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const parsed = optionalInteger(value);
  if (parsed === undefined) {
    throw providerInputError("duration must be an integer");
  }
  return parsed;
}

function buildGeminiOmniFlashSubmitRequest(rawInput: Record<string, unknown>): {
  endpoint: string;
  body: Record<string, unknown>;
} {
  const normalized: GeminiOmniFlashSubmitInput = {
    mode: readOptionalEnum(rawInput.mode, "mode", geminiOmniFlashModes),
    prompt: readOptionalPrompt(rawInput.prompt),
    imageUrl: readOptionalUrlString(rawInput.imageUrl, "imageUrl"),
    endImageUrl: readOptionalUrlString(rawInput.endImageUrl, "endImageUrl"),
    imageUrls: readOptionalUrlArray(rawInput.imageUrls, "imageUrls"),
    referenceVideoUrls: readOptionalUrlArray(rawInput.referenceVideoUrls, "referenceVideoUrls"),
    videoUrl: readOptionalUrlString(rawInput.videoUrl, "videoUrl"),
    aspectRatio: readOptionalEnum(rawInput.aspectRatio, "aspectRatio", geminiOmniFlashAspectRatios),
    resolution: readOptionalEnum(rawInput.resolution, "resolution", geminiOmniFlashResolutions),
    duration: readOptionalDuration(rawInput.duration),
  };

  const issues = collectGeminiOmniFlashSubmitIssues(normalized);
  if (issues.length > 0) {
    throw providerInputError(issues[0]!.message);
  }

  const mode = resolveGeminiOmniFlashMode(normalized)!;
  const trimmedPrompt = normalized.prompt?.trim();
  const endpoint = endpointPathByMode[mode];

  switch (mode) {
    case "text_to_video":
      return {
        endpoint,
        body: compactObject({
          prompt: trimmedPrompt,
          aspect_ratio: normalized.aspectRatio,
          resolution: normalized.resolution,
          duration: normalized.duration,
        }),
      };
    case "image_to_video":
      return {
        endpoint,
        body: compactObject({
          prompt: trimmedPrompt,
          image_url: normalized.imageUrl,
          end_image_url: normalized.endImageUrl,
          aspect_ratio: normalized.aspectRatio,
          resolution: normalized.resolution,
          duration: normalized.duration,
        }),
      };
    case "reference_to_video":
      return {
        endpoint,
        body: compactObject({
          prompt: trimmedPrompt,
          image_urls: normalized.imageUrls,
          reference_video_urls: normalized.referenceVideoUrls,
          aspect_ratio: normalized.aspectRatio,
          resolution: normalized.resolution,
          duration: normalized.duration,
        }),
      };
    case "edit":
      return {
        endpoint,
        body: compactObject({
          prompt: trimmedPrompt,
          video_url: normalized.videoUrl,
          resolution: normalized.resolution,
        }),
      };
    case "extend":
      return {
        endpoint,
        body: compactObject({
          prompt: trimmedPrompt,
          video_url: normalized.videoUrl,
          resolution: normalized.resolution,
          duration: normalized.duration,
        }),
      };
    case "upscale":
      return {
        endpoint,
        body: compactObject({
          video_url: normalized.videoUrl,
          resolution: normalized.resolution,
        }),
      };
  }
}

async function requestFalJson(
  apiKey: string,
  fetcher: typeof fetch,
  parentSignal: AbortSignal | undefined,
  method: "GET" | "POST",
  url: string,
  body?: Record<string, unknown>,
): Promise<HttpJsonResult> {
  return runProviderRequest({ label: "Gemini Omni Flash", signal: parentSignal }, async (signal) => {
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
          invalidJsonMessage: "Gemini Omni Flash returned an invalid JSON response",
        })
      : await readProviderErrorBody(response, "Gemini Omni Flash", signal);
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
    `Gemini Omni Flash request failed with HTTP ${response.status}`;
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

function throwGeminiOmniFlashHttpError(response: Response, payload: unknown, phase: RequestPhase): never {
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
