import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  readProviderErrorBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "imagineart";
const providerName = "ImagineArt API";
const apiBaseUrl = "https://api.imagine.art/v1";

interface ImagineArtRequest {
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

function requestImagineArt(context: ApiKeyProviderContext, input: ImagineArtRequest): Promise<unknown> {
  return runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      // Endpoints are fixed. A redirect must never replay a prompt to another origin.
      fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
      headers: { authorization: `Bearer ${context.apiKey}` },
      signal,
      path: input.path,
      query: input.query,
      body: input.body,
      phase: input.phase,
      readError: readImagineArtError,
    }),
  );
}

/** ImagineArt reports failures as `{ status: "error", code, message }`. */
async function readImagineArtError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(optionalRecord(payload)?.message) ?? fallback.message;
  // ImagineArt answers HTTP 401 for an invalid, revoked or expired key.
  if (response.status === 401)
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  // HTTP 402 means the balance or the key's credit cap ran out.
  if (response.status === 402) return new ProviderRequestError(402, message, payload, "insufficient_credit");
  // A disabled model (410) or a rejected prompt (451) is the caller's input, not an outage.
  if (response.status === 410 || response.status === 451)
    return new ProviderRequestError(400, message, payload, "invalid_input");
  return new ProviderRequestError(fallback.status, message, withRetryAfterSeconds(response, payload), fallback.code);
}

async function listModels(
  context: ApiKeyProviderContext,
  query: ImagineArtRequest["query"],
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const result = objectPayload(
    await requestImagineArt(context, { path: "/models", query, phase }),
    "ImagineArt model list",
  );
  arrayPayload(result.data, "ImagineArt model list data");
  return result;
}

async function generate(
  context: ApiKeyProviderContext,
  kind: "image" | "video",
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return objectPayload(
    await requestImagineArt(context, { path: `/${kind}/generate`, body: input }),
    `ImagineArt ${kind} generation`,
  );
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, {
  list_models(input, context) {
    return listModels(context, {
      limit: typeof input.limit === "number" ? input.limit : undefined,
      cursor: optionalString(input.cursor),
    });
  },
  generate_image(input, context) {
    return generate(context, "image", input);
  },
  generate_video(input, context) {
    return generate(context, "video", input);
  },
  async get_generation_status(input, context) {
    return objectPayload(
      await requestImagineArt(context, { path: `/generations/${encodeURIComponent(String(input.id))}/status` }),
      "ImagineArt generation status",
    );
  },
});

export const credentialValidators: CredentialValidators = {
  // The model list rejects an invalid key with 401 and runs no generation.
  async apiKey(input, { fetcher, signal }) {
    await listModels({ apiKey: input.apiKey, fetcher, signal }, undefined, "validate");
    return { metadata: { validationEndpoint: "/models" } };
  },
};
