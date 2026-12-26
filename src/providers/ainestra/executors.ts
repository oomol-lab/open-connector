import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { optionalBoolean, optionalInteger, optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment, hasPathTraversalSegment } from "../../core/request.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  readProviderErrorBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "ainestra";
const providerName = "Ainestra Cloud API";
const apiBaseUrl = "https://api.ainestracloud.com";
const submitTimeoutMs = 120_000;

interface AinestraRequest {
  path: string;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  phase?: ProviderRequestPhase;
}

type AinestraActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

function requestAinestra(context: ApiKeyProviderContext, input: AinestraRequest): Promise<unknown> {
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: input.body ? submitTimeoutMs : undefined },
    (signal) =>
      requestJson({
        providerName,
        baseUrl: apiBaseUrl,
        // Fixed API origin; a redirect must never replay credentials or prompts to another host.
        fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
        headers: {
          authorization: `Bearer ${context.apiKey}`,
          ...input.headers,
        },
        signal,
        method: input.method,
        path: input.path,
        body: input.body,
        phase: input.phase,
        readError: readAinestraError,
      }),
  );
}

async function readAinestraError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const record = optionalRecord(payload);
  const message =
    optionalString(optionalRecord(record?.error)?.message) ?? optionalString(record?.message) ?? fallback.message;

  if (response.status === 402) {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  return new ProviderRequestError(fallback.status, message, withRetryAfterSeconds(response, payload), fallback.code);
}

function requireTaskId(input: Record<string, unknown>): string {
  const raw = optionalString(input.task_id);
  if (!raw || hasPathTraversalSegment(raw) || raw.includes("/") || raw.includes("\\")) {
    throw providerInputError("task_id must be a non-empty task identifier without path separators");
  }
  return encodePathSegment(raw);
}

function validateHttpsImageUrl(raw: unknown, fieldName = "image_url"): string | undefined {
  const value = optionalString(raw);
  if (!value) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw providerInputError(`${fieldName} must be a valid HTTPS URL`);
  }
  if (parsed.protocol !== "https:") {
    throw providerInputError(`${fieldName} must use https://`);
  }
  if (parsed.username || parsed.password) {
    throw providerInputError(`${fieldName} must not contain embedded credentials`);
  }
  return parsed.toString();
}

function validateHttpsImageUrls(raw: unknown): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw providerInputError("images must be a non-empty array of HTTPS URLs");
  }
  const urls: string[] = [];
  for (const item of raw) {
    const validated = validateHttpsImageUrl(item, "images");
    if (!validated) {
      throw providerInputError("images entries must be valid HTTPS URLs");
    }
    urls.push(validated);
  }
  return urls;
}

function buildWriteHeaders(input: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {};
  const idempotencyKey = optionalString(input.idempotency_key);
  if (idempotencyKey) {
    headers["idempotency-key"] = idempotencyKey;
  }
  const maxCostUsd = optionalNumber(input.max_cost_usd);
  if (maxCostUsd !== undefined) {
    if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) {
      throw providerInputError("max_cost_usd must be a positive number");
    }
    headers["x-max-cost"] = String(maxCostUsd);
  }
  return headers;
}

const ainestraActionHandlers: ProviderActionHandlers<typeof service, AinestraActionHandler> = {
  async list_video_models(_input, context) {
    return objectPayload(await requestAinestra(context, { path: "/v1/videos/models" }), "Ainestra video model catalog");
  },

  async estimate_video_cost(input, context) {
    const model = optionalString(input.model);
    if (!model) {
      throw providerInputError("model is required");
    }
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/videos/estimate",
        method: "POST",
        body: {
          model,
          seconds: optionalInteger(input.seconds),
          aspect_ratio: optionalString(input.aspect_ratio),
          resolution: optionalString(input.resolution),
        },
      }),
      "Ainestra video cost estimate",
    );
  },

  async submit_video_generation(input, context) {
    const model = optionalString(input.model);
    const prompt = optionalString(input.prompt);
    if (!model || !prompt) {
      throw providerInputError("model and prompt are required");
    }
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/videos",
        method: "POST",
        body: {
          model,
          prompt,
          seconds: optionalInteger(input.seconds) ?? 5,
          aspect_ratio: optionalString(input.aspect_ratio) ?? "16:9",
          resolution: optionalString(input.resolution),
          image_url: validateHttpsImageUrl(input.image_url, "image_url"),
        },
        headers: buildWriteHeaders(input),
      }),
      "Ainestra video task submission",
    );
  },

  async get_video_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/videos/${taskId}` }), "Ainestra video task");
  },

  async submit_image_generation(input, context) {
    const model = optionalString(input.model);
    const prompt = optionalString(input.prompt);
    if (!model || !prompt) {
      throw providerInputError("model and prompt are required");
    }
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/images/generations/async",
        method: "POST",
        body: {
          model,
          prompt,
          size: optionalString(input.size) ?? "2048x2048",
          n: optionalInteger(input.n),
        },
        headers: buildWriteHeaders(input),
      }),
      "Ainestra image task submission",
    );
  },

  async get_image_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/images/tasks/${taskId}` }), "Ainestra image task");
  },

  async submit_music_generation(input, context) {
    const model = optionalString(input.model);
    const prompt = optionalString(input.prompt);
    if (!model || !prompt) {
      throw providerInputError("model and prompt are required");
    }
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/music/generations",
        method: "POST",
        body: {
          model,
          prompt,
          instrumental: optionalBoolean(input.instrumental),
          style: optionalString(input.style),
          title: optionalString(input.title),
        },
        headers: buildWriteHeaders(input),
      }),
      "Ainestra music task submission",
    );
  },

  async get_music_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/music/tasks/${taskId}` }), "Ainestra music task");
  },

  async submit_3d_generation(input, context) {
    const model = optionalString(input.model);
    if (!model) {
      throw providerInputError("model is required");
    }
    const prompt = optionalString(input.prompt);
    const images = validateHttpsImageUrls(input.images);
    if (!prompt && !images) {
      throw providerInputError("At least one of prompt or images is required for 3D generation");
    }
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/3d/generations",
        method: "POST",
        body: {
          model,
          prompt,
          images,
        },
        headers: buildWriteHeaders(input),
      }),
      "Ainestra 3D task submission",
    );
  },

  async get_3d_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/3d/tasks/${taskId}` }), "Ainestra 3D task");
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, ainestraActionHandlers);

export const credentialValidators: CredentialValidators = {
  // /v1/models requires a valid key (HTTP 401 otherwise) and incurs zero generation cost.
  async apiKey(input, { fetcher, signal }) {
    const result = objectPayload(
      await requestAinestra({ apiKey: input.apiKey, fetcher, signal }, { path: "/v1/models", phase: "validate" }),
      "Ainestra model list",
    );
    arrayPayload(result.data, "Ainestra model list data");
    return { metadata: { validationEndpoint: "/v1/models" } };
  },
};
