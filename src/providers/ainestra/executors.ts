import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { randomUUID } from "node:crypto";
import { optionalNumber, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment, hasPathTraversalSegment } from "../../core/request.ts";
import { arrayPayload, createJsonRequestError, definedBody, objectPayload, requestJson } from "../http-json-runtime.ts";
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

  if (response.status === 401) {
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  }
  if (response.status === 402) {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  if (response.status === 403) {
    return new ProviderRequestError(403, message, payload, "provider_error");
  }
  return new ProviderRequestError(fallback.status, message, withRetryAfterSeconds(response, payload), fallback.code);
}

function requireTaskId(input: Record<string, unknown>): string {
  const raw = optionalString(input.task_id)?.trim();
  if (!raw || hasPathTraversalSegment(raw) || raw.includes("/") || raw.includes("\\")) {
    throw providerInputError("task_id must be a non-empty task identifier without path separators");
  }
  return encodePathSegment(raw);
}

function validateHttpsImageUrl(raw: unknown): string | undefined {
  const value = optionalString(raw)?.trim();
  if (!value) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw providerInputError("image_url must be a valid HTTPS URL");
  }
  if (parsed.protocol !== "https:") {
    throw providerInputError("image_url must use https://");
  }
  if (parsed.username || parsed.password) {
    throw providerInputError("image_url must not contain embedded credentials");
  }
  return parsed.toString();
}

function buildWriteHeaders(input: Record<string, unknown>, prefix: string): Record<string, string> {
  const headers: Record<string, string> = {
    "idempotency-key": optionalString(input.idempotency_key)?.trim() || `ainestra-${prefix}-${randomUUID()}`,
  };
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
    const model = optionalString(input.model)?.trim();
    if (!model) {
      throw providerInputError("model is required");
    }
    const body = definedBody({
      model,
      duration: optionalNumber(input.duration),
      aspect_ratio: optionalString(input.aspect_ratio)?.trim(),
      resolution: optionalString(input.resolution)?.trim(),
    });
    return objectPayload(
      await requestAinestra(context, { path: "/v1/videos/estimate", method: "POST", body }),
      "Ainestra video cost estimate",
    );
  },

  async submit_video_generation(input, context) {
    const model = optionalString(input.model)?.trim();
    const prompt = optionalString(input.prompt)?.trim();
    if (!model || !prompt) {
      throw providerInputError("model and prompt are required");
    }
    const body = definedBody({
      model,
      prompt,
      duration: optionalNumber(input.duration) ?? 5,
      aspect_ratio: optionalString(input.aspect_ratio)?.trim() || "16:9",
      image_url: validateHttpsImageUrl(input.image_url),
    });
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/videos",
        method: "POST",
        body,
        headers: buildWriteHeaders(input, "vid"),
      }),
      "Ainestra video task submission",
    );
  },

  async get_video_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/videos/${taskId}` }), "Ainestra video task");
  },

  async submit_image_generation(input, context) {
    const model = optionalString(input.model)?.trim();
    const prompt = optionalString(input.prompt)?.trim();
    if (!model || !prompt) {
      throw providerInputError("model and prompt are required");
    }
    const body = definedBody({
      model,
      prompt,
      size: optionalString(input.size)?.trim() || "2048x2048",
      response_format: optionalString(input.response_format)?.trim() || "url",
    });
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/images/generations/async",
        method: "POST",
        body,
        headers: buildWriteHeaders(input, "img"),
      }),
      "Ainestra image task submission",
    );
  },

  async get_image_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/images/tasks/${taskId}` }), "Ainestra image task");
  },

  async submit_music_generation(input, context) {
    const model = optionalString(input.model)?.trim();
    const prompt = optionalString(input.prompt)?.trim();
    if (!model || !prompt) {
      throw providerInputError("model and prompt are required");
    }
    const body = definedBody({
      model,
      prompt,
      make_instrumental: Boolean(input.make_instrumental),
      tags: optionalString(input.tags)?.trim(),
      title: optionalString(input.title)?.trim(),
    });
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/music/generations",
        method: "POST",
        body,
        headers: buildWriteHeaders(input, "mus"),
      }),
      "Ainestra music task submission",
    );
  },

  async get_music_task(input, context) {
    const taskId = requireTaskId(input);
    return objectPayload(await requestAinestra(context, { path: `/v1/music/tasks/${taskId}` }), "Ainestra music task");
  },

  async submit_3d_generation(input, context) {
    const model = optionalString(input.model)?.trim();
    if (!model) {
      throw providerInputError("model is required");
    }
    const prompt = optionalString(input.prompt)?.trim();
    const imageUrl = validateHttpsImageUrl(input.image_url);
    if (!prompt && !imageUrl) {
      throw providerInputError("At least one of prompt or image_url is required for 3D generation");
    }
    const body = definedBody({
      model,
      prompt,
      image_url: imageUrl,
    });
    return objectPayload(
      await requestAinestra(context, {
        path: "/v1/3d/generations",
        method: "POST",
        body,
        headers: buildWriteHeaders(input, "3d"),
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
