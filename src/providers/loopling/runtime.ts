import type { CredentialValidationResult, ProviderExecutors } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringArray,
  requiredNumber,
} from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { readTransitFileInput } from "../provider-files.ts";
import {
  createProviderRetryDetails,
  encodeNonDotPathSegment,
  ProviderDispatchRequestError,
  ProviderRequestError,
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

export const looplingApiBaseUrl = "https://loopling.ai/v1";

const accountPath = "/me";
// loopling reads the frame images, for up to 60 seconds, before it answers a submission.
const createVideoTimeoutMs = 90_000;
const uploadTimeoutMs = 120_000;
const maxImageBytes = 20 * 1024 * 1024;

type LooplingActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface LooplingRequestOptions {
  method?: "GET" | "POST";
  path: string;
  body?: Record<string, unknown> | FormData;
  headers?: Record<string, string>;
  timeoutMs?: number;
  mode?: "validate" | "execute";
  context: ApiKeyProviderContext;
}

const looplingActionHandlers: ProviderActionHandlers<"loopling", LooplingActionHandler> = {
  get_balance: getBalance,
  list_models: listModels,
  upload_image: uploadImage,
  create_video: createVideo,
  async get_video(input, context) {
    return { generation: readGeneration(await looplingRequest({ path: generationPath(input), context })) };
  },
  async cancel_video(input, context) {
    const path = `${generationPath(input)}/cancel`;
    return { generation: readGeneration(await looplingRequest({ method: "POST", path, context })) };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("loopling", looplingActionHandlers);

export async function validateLooplingCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const account = requiredResponseRecord(
    await looplingRequest({ path: accountPath, mode: "validate", context: { apiKey, fetcher, signal } }),
    "loopling account response",
  );
  return {
    profile: {
      accountId: requiredResponseString(account.user_id, "loopling account user_id"),
      displayName: optionalString(optionalRecord(account.key)?.name) ?? "loopling API Key",
    },
    metadata: { validationEndpoint: accountPath },
  };
}

async function getBalance(_input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const account = requiredResponseRecord(
    await looplingRequest({ path: accountPath, context }),
    "loopling account response",
  );
  const key = requiredResponseRecord(account.key, "loopling account key");
  const ink = requiredResponseRecord(account.ink, "loopling account ink");
  // The API counts in ink, and one ink is one US cent.
  return {
    balanceUsd: requiredNumber(ink.balance, "loopling account ink.balance", providerResponseError) / 100,
    keyLimitUsd:
      key.ink_limit === null
        ? null
        : requiredNumber(key.ink_limit, "loopling account key.ink_limit", providerResponseError) / 100,
    keyChargedUsd: requiredNumber(key.ink_charged, "loopling account key.ink_charged", providerResponseError) / 100,
  };
}

async function listModels(_input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const catalog = requiredResponseRecord(await looplingRequest({ path: "/models", context }), "loopling model list");
  if (!Array.isArray(catalog.data)) {
    throw providerResponseError("loopling model list must include a data array");
  }
  return { models: catalog.data.flatMap((item) => summarizeModel(optionalRecord(item) ?? {})) };
}

/** The model as create_video needs it, or nothing when it makes no video or takes no requests now. */
function summarizeModel(model: Record<string, unknown>): Record<string, unknown>[] {
  const id = optionalString(model.id);
  const constraints = optionalRecord(model.constraints) ?? {};
  const duration = optionalRecord(constraints.duration_seconds);
  const minDuration = optionalInteger(duration?.min);
  const maxDuration = optionalInteger(duration?.max);
  const availability = optionalRecord(optionalRecord(model.availability)?.resolutions);
  const resolutions = (optionalStringArray(constraints.resolutions) ?? []).filter(
    (resolution) => availability?.[resolution] !== false,
  );
  if (model.type !== "video" || model.available === false || resolutions.length === 0) {
    return [];
  }
  if (!id || minDuration === undefined || maxDuration === undefined) {
    return [];
  }
  const prices = optionalRecord(optionalRecord(model.pricing)?.usd_payg_per_second);
  const firstFrame = constraints.frames !== false;
  return [
    {
      id,
      name: optionalString(model.label) ?? id,
      resolutions,
      aspectRatios: optionalStringArray(constraints.aspect_ratios) ?? [],
      minDuration,
      maxDuration,
      firstFrame,
      lastFrame: firstFrame && constraints.last_frame !== false,
      soundAlways: constraints.sound_always === true,
      usdPerSecond: Object.fromEntries(
        resolutions.flatMap((resolution) => {
          const price = prices?.[resolution];
          return typeof price === "number" ? [[resolution, price]] : [];
        }),
      ),
    },
  ];
}

async function uploadImage(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const image = await readTransitFileInput(input.file, context);
  if (image.sizeBytes > maxImageBytes) {
    throw new ProviderRequestError(413, "loopling accepts images up to 20 MiB.");
  }
  const body = new FormData();
  body.set("file", image.file, image.name);
  const file = requiredResponseRecord(
    await looplingRequest({ method: "POST", path: "/files", body, timeoutMs: uploadTimeoutMs, context }),
    "loopling file response",
  );
  requiredResponseString(file.id, "loopling file id");
  return { file };
}

async function createVideo(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<unknown> {
  const idempotencyKey = optionalString(input.idempotencyKey) ?? crypto.randomUUID();
  const body = {
    model: requiredInputString(input.model, "model"),
    prompt: requiredInputString(input.prompt, "prompt"),
    duration: optionalInteger(input.duration),
    resolution: optionalString(input.resolution),
    aspect_ratio: optionalString(input.aspectRatio),
    generate_audio: optionalBoolean(input.generateAudio),
    seed: optionalInteger(input.seed),
    first_frame_url: optionalString(input.firstFrameUrl),
    last_frame_url: optionalString(input.lastFrameUrl),
    metadata: { client: "open-connector" },
  };
  try {
    const payload = await looplingRequest({
      method: "POST",
      path: "/video/generations",
      body,
      headers: { "idempotency-key": idempotencyKey },
      timeoutMs: createVideoTimeoutMs,
      context,
    });
    return { generation: readGeneration(payload) };
  } catch (error) {
    if (!(error instanceof ProviderRequestError) || isDefiniteAnswer(error)) {
      throw error;
    }
    // A timeout, a lost connection, a gateway page or an internal error leaves open whether the billed video started.
    // The key is the only way back to it, so a caller who gave none has to learn it here.
    throw new ProviderRequestError(
      error.status,
      `${error.message.replace(/\.$/u, "")}. The video may have been started. Call create_video again with the same input and idempotencyKey ${idempotencyKey} to get that video instead of a second one.`,
      { ...optionalRecord(error.details), idempotencyKey },
      error.code,
    );
  }
}

/**
 * Whether the error itself says what to do next: this runtime never sent the request, or loopling answered it in its
 * own error shape. A 500 in that shape is the exception, because loopling may have accepted the video before it failed.
 */
function isDefiniteAnswer(error: ProviderRequestError): boolean {
  return (
    error instanceof ProviderDispatchRequestError ||
    (optionalRecord(error.details)?.error !== undefined && error.status !== 500)
  );
}

function generationPath(input: Record<string, unknown>): string {
  return `/video/generations/${encodeNonDotPathSegment(requiredInputString(input.id, "id"))}`;
}

function readGeneration(payload: unknown): Record<string, unknown> {
  const generation = requiredResponseRecord(payload, "loopling generation response");
  requiredResponseString(generation.id, "loopling generation id");
  requiredResponseString(generation.status, "loopling generation status");
  return generation;
}

async function looplingRequest(options: LooplingRequestOptions): Promise<unknown> {
  const { context, body } = options;
  return runProviderRequest(
    { label: "loopling", signal: context.signal, timeoutMs: options.timeoutMs },
    async (signal) => {
      const headers = new Headers({
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
        ...options.headers,
      });
      if (body && !(body instanceof FormData)) {
        headers.set("content-type", "application/json");
      }
      const response = await context.fetcher(`${looplingApiBaseUrl}${options.path}`, {
        method: options.method ?? "GET",
        headers,
        body: body instanceof FormData ? body : body && JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        const payload = await readProviderErrorBody(response, "loopling", signal);
        throw mapLooplingError(response, payload, options.mode ?? "execute");
      }
      return readProviderJsonBody(response, {
        emptyBody: undefined,
        invalidJsonMessage: "loopling returned invalid JSON",
      });
    },
  );
}

/** loopling reports errors as `{ error: { type, code, message, param?, request_id } }`. */
function mapLooplingError(response: Response, payload: unknown, mode: "validate" | "execute"): ProviderRequestError {
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message =
    optionalString(error?.message)?.slice(0, 500) ?? `loopling request failed with status ${response.status}`;
  // A gateway in front of the API can answer with a body of its own, which says nothing about the request.
  const envelope = optionalString(error?.type) ? payload : undefined;
  const details = createProviderRetryDetails(envelope, readRetryAfterSeconds(response.headers));

  // 402 is an empty balance or a spent key limit, tier_gated an account without added funds. The key itself is valid.
  if (response.status === 402 || error?.code === "tier_gated") {
    return new ProviderRequestError(402, message, details, "insufficient_credit");
  }
  if (mode === "validate" && response.status === 401) {
    return new ProviderRequestError(400, message, details);
  }
  return new ProviderRequestError(response.status, message, details);
}
