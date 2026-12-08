import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { Tripo3dGenerationSubmitInput } from "./contract.ts";

import { compactObject, optionalNumber, optionalRecord, optionalString, optionalBoolean } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  requiredResponseString,
  requiredResponseRecord,
  requiredInputString,
  runProviderRequest,
  readProviderErrorBody,
  readProviderJsonBody,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import { collectTripo3dGenerationIssues, resolveTripo3dGenerationMode, resolveTripo3dModel } from "./contract.ts";
export const tripo3dApiBaseUrl = "https://openapi.tripo3d.ai/v3";
function buildTripo3dGenerationSubmitRequest(raw: Record<string, unknown>) {
  const input = raw as Tripo3dGenerationSubmitInput;
  const issues = collectTripo3dGenerationIssues(input);
  if (issues.length) throw providerInputError(issues[0]!.message);
  const mode = resolveTripo3dGenerationMode(input);
  const endpoint =
    mode === "text_to_3d" ? "text-to-model" : mode === "image_to_3d" ? "image-to-model" : "multiview-to-model";
  const directions = ["front", "left", "back", "right"];
  return {
    endpoint: `/v3/generation/${endpoint}`,
    body: compactObject({
      model: resolveTripo3dModel(input),
      prompt: input.prompt?.trim(),
      negative_prompt: input.negativePrompt?.trim(),
      input: input.imageUrl,
      inputs: input.imageUrls?.map((url, index) => ({ [directions[index]!]: url })),
      face_limit: input.faceLimit,
      texture: input.texture ?? true,
      pbr: input.pbr ?? true,
      texture_quality: input.textureQuality ?? "standard",
      geometry_quality: input.geometryQuality,
      texture_alignment: input.textureAlignment,
      orientation: input.orientation,
      auto_size: input.autoSize,
      upscale: input.upscale,
      model_seed: input.modelSeed,
      image_seed: input.imageSeed,
      texture_seed: input.textureSeed,
      delight: input.delight,
      quad: input.quad,
      export_uv: input.exportUv,
      export_orientation: input.exportOrientation,
      texture_version: input.textureVersion,
    }),
  };
}

async function requestTripo(
  context: ApiKeyProviderContext,
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return runProviderRequest({ label: "Tripo3D", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(`https://openapi.tripo3d.ai${endpoint}`, {
      method: body ? "POST" : "GET",
      headers: { "authorization": `Bearer ${context.apiKey}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    if (!response.ok) {
      const payload = optionalRecord(await readProviderErrorBody(response, "Tripo3D", signal));
      throw new ProviderRequestError(
        response.status,
        optionalString(payload?.message) ??
          optionalString(payload?.error) ??
          `Tripo3D request failed (${response.status})`,
        withRetryAfterSeconds(response),
        response.status === 429
          ? "rate_limited"
          : response.status === 401 && (payload?.code === 2 || payload?.code === 1002)
            ? "authorization_failed"
            : response.status === 403 && payload?.code === 2010
              ? "insufficient_credit"
              : response.status === 400 || response.status === 404
                ? "invalid_input"
                : "provider_error",
      );
    }
    const payload = requiredResponseRecord(
      await readProviderJsonBody(response, { emptyBody: undefined, invalidJsonMessage: "Invalid Tripo3D response" }),
      "Tripo3D response",
    );
    if (payload.code !== 0)
      throw providerResponseError(optionalString(payload.message) ?? `Tripo3D request failed (${payload.code})`);
    return requiredResponseRecord(payload.data, "Tripo3D response data");
  });
}
export async function validateTripo3dCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  await requestTripo({ apiKey, fetcher, signal }, "/v3/account/balance");
  return {
    profile: { accountId: "tripo3d:api_key", displayName: "Tripo API Key" },
    metadata: { apiBaseUrl: tripo3dApiBaseUrl },
  };
}
export const tripo3dActionHandlers: ProviderActionHandlers<"tripo3d", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async submit_3d_generation(input, context) {
    const request = buildTripo3dGenerationSubmitRequest(input);
    const task = await requestTripo(context, request.endpoint, request.body);
    return { taskId: requiredResponseString(task.task_id, "task_id") };
  },
  async get_3d_task(input, context) {
    const taskId = requiredInputString(input.taskId, "taskId");
    const task = await requestTripo(context, `/v3/tasks/${encodePathSegment(taskId)}`);
    const status = requiredResponseString(task.status, "status");
    const output = optionalRecord(task.output);
    const state =
      status === "queued" || status === "running" || status === "unknown"
        ? "processing"
        : status === "success"
          ? "succeeded"
          : status === "banned"
            ? "failed"
            : status;
    if (!["processing", "succeeded", "failed", "cancelled", "expired"].includes(state))
      throw providerResponseError(`Unknown Tripo3D task status: ${status}`);
    return compactObject({
      taskId,
      state,
      progress: optionalNumber(task.progress),
      modelUrl: optionalString(output?.model_url),
      renderedImageUrl: optionalString(output?.rendered_image_url),
      output,
      filesExpired: optionalBoolean(task.files_expired),
      filesExpireAt: optionalString(task.files_expire_at),
      error:
        task.error_code !== undefined || task.error_message !== undefined
          ? compactObject({
              code: task.error_code === undefined ? undefined : String(task.error_code),
              message: optionalString(task.error_message),
            })
          : undefined,
    });
  },
};
