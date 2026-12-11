import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { MeshyGenerationMode } from "./contract.ts";

import {
  nullableInteger,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const meshyApiBaseUrl = "https://api.meshy.ai/openapi/v2";

const balancePath = "/balance";
// Meshy rejects a textured task without a texture model, so the connector picks its most complete one.
const defaultTextureModel = "meshy-7";

type MeshyPhase = "validate" | "execute";

interface MeshyRequest {
  method: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
  phase?: MeshyPhase;
}

const generationPaths: Record<MeshyGenerationMode, string> = {
  text_to_3d: "/text-to-3d",
  image_to_3d: "/image-to-3d",
  multi_image_to_3d: "/multi-image-to-3d",
};

export const meshyActionHandlers: ProviderActionHandlers<"meshy", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  async submit_3d_generation(input, context) {
    const mode = resolveGenerationMode(input);
    const task = await requestMeshy(context, {
      method: "POST",
      path: generationPaths[mode],
      body: buildGenerationBody(mode, input),
    });
    return { taskId: requiredResponseString(task.id, "id") };
  },
  async get_3d_task(input, context) {
    const taskId = requiredInputString(input.taskId, "taskId");
    const task = await requestMeshy(context, { method: "GET", path: `/tasks/${encodePathSegment(taskId)}` });
    const status = requiredResponseString(task.status, "status");
    const output = optionalRecord(task.output);
    const modelUrls = optionalRecord(output?.model_urls);
    const taskError = optionalRecord(task.task_error);
    return {
      taskId: optionalString(task.id) ?? taskId,
      type: optionalString(task.type),
      state: normalizeTaskState(status),
      status,
      progress: optionalInteger(task.progress),
      modelUrl: optionalString(modelUrls?.glb),
      modelUrls,
      thumbnailUrl: optionalString(output?.thumbnail_url),
      expiresAt: optionalInteger(task.expires_at),
      consumedCredits: optionalInteger(task.consumed_credits),
      output,
      error: taskError
        ? {
            type: optionalString(taskError.type),
            code: optionalString(taskError.code),
            message: optionalString(taskError.message),
          }
        : undefined,
    };
  },
  async get_balance(_input, context) {
    const balance = await requestMeshy(context, { method: "GET", path: balancePath });
    return {
      balance: optionalInteger(balance.balance),
      monthlyCredits: optionalInteger(balance.monthly_credits),
      permanentCredits: optionalInteger(balance.permanent_credits),
      monthlyResetsAt: nullableInteger(balance.monthly_resets_at),
    };
  },
};

/**
 * Validate a key against the balance endpoint, which is free and answers 401 for an unknown key.
 */
export async function validateMeshyCredential(
  input: { apiKey: string },
  options: { fetcher: typeof fetch; signal?: AbortSignal },
): Promise<CredentialValidationResult> {
  await requestMeshy(
    { apiKey: input.apiKey, fetcher: options.fetcher, signal: options.signal },
    { method: "GET", path: balancePath, phase: "validate" },
  );
  return {
    profile: { accountId: "meshy:api_key", displayName: "Meshy API Key" },
    metadata: { apiBaseUrl: meshyApiBaseUrl },
  };
}

function resolveGenerationMode(input: Record<string, unknown>): MeshyGenerationMode {
  const given = [input.prompt, input.imageUrl, input.imageUrls].filter((value) => value !== undefined).length;
  if (given !== 1) throw providerInputError("Send exactly one of prompt, imageUrl or imageUrls");
  const mode = optionalString(input.mode);
  const inferred: MeshyGenerationMode =
    input.imageUrls !== undefined ? "multi_image_to_3d" : input.imageUrl !== undefined ? "image_to_3d" : "text_to_3d";
  if (mode !== undefined && mode !== inferred) {
    throw providerInputError(`mode ${mode} does not match the input; ${inferred} input was sent`);
  }
  return inferred;
}

function buildGenerationBody(mode: MeshyGenerationMode, input: Record<string, unknown>): Record<string, unknown> {
  const shouldTexture = optionalBoolean(input.shouldTexture);
  return {
    prompt: mode === "text_to_3d" ? requiredInputString(input.prompt, "prompt") : undefined,
    image_url: mode === "image_to_3d" ? requiredInputString(input.imageUrl, "imageUrl") : undefined,
    image_urls: mode === "multi_image_to_3d" ? optionalStringArray(input.imageUrls) : undefined,
    ai_model: optionalString(input.aiModel),
    should_texture: shouldTexture,
    texture_model: shouldTexture === false ? undefined : (optionalString(input.textureModel) ?? defaultTextureModel),
    texture_prompt: optionalString(input.texturePrompt),
    texture_image_url: optionalString(input.textureImageUrl),
    enable_pbr: optionalBoolean(input.enablePbr),
    texture_resolution: optionalString(input.textureResolution),
    geometry_resolution: optionalString(input.geometryResolution),
    should_remesh: optionalBoolean(input.shouldRemesh),
    target_polycount: optionalInteger(input.targetPolycount),
    topology: optionalString(input.topology),
    pose_mode: optionalString(input.poseMode),
    target_formats: optionalStringArray(input.targetFormats),
    auto_size: optionalBoolean(input.autoSize),
    origin_at: optionalString(input.originAt),
    moderation: optionalBoolean(input.moderation),
  };
}

function normalizeTaskState(status: string): "processing" | "succeeded" | "failed" | "cancelled" {
  switch (status) {
    case "PENDING":
    case "IN_PROGRESS":
      return "processing";
    case "SUCCEEDED":
      return "succeeded";
    case "FAILED":
      return "failed";
    case "CANCELED":
      return "cancelled";
    default:
      throw providerResponseError(`Unknown Meshy task status: ${status}`);
  }
}

async function requestMeshy(context: ApiKeyProviderContext, request: MeshyRequest): Promise<Record<string, unknown>> {
  const headers = new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${context.apiKey}`,
    "user-agent": providerUserAgent,
  });
  if (request.body) headers.set("content-type", "application/json");
  return runProviderRequest({ signal: context.signal, label: "Meshy" }, async (signal) => {
    const response = await context.fetcher(`${meshyApiBaseUrl}${request.path}`, {
      method: request.method,
      headers,
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal,
    });
    if (!response.ok) throw await readMeshyError(response, request.phase ?? "execute", signal);
    const payload = await readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "Meshy returned malformed JSON",
    });
    return requiredResponseRecord(payload, "Meshy response");
  });
}

/**
 * Read a failed Meshy response for the raw proxy, with the same classification as actions.
 */
export function readMeshyProxyError(response: Response): Promise<ProviderRequestError> {
  return readMeshyError(response, "execute");
}

/**
 * Meshy errors are `{ type, code, message, doc_url }`, except a rejected key, which is `{ message }`.
 */
async function readMeshyError(
  response: Response,
  phase: MeshyPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "Meshy", signal);
  const body = optionalRecord(payload);
  const message = optionalString(body?.message) ?? `Meshy request failed with HTTP ${response.status}`;
  // A rejected key while connecting is a form error, not a reconnect prompt.
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return providerInputError(message);
  }
  // Moderation refusals are 403 with an invalid_input type: the input must change, the key is fine.
  if (response.status === 403 && optionalString(body?.type) === "invalid_input") {
    return new ProviderRequestError(403, message, payload, "invalid_input");
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
