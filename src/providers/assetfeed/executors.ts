import type {
  CredentialValidationResult,
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../../core/types.ts";
import type { ProviderActionHandlers, ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import { optionalInteger, optionalNumber, optionalRawString, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerUserAgent,
  ProviderRequestError,
  readProviderJsonBody,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "assetfeed";
const assetfeedApiBaseUrl = "https://api.assetfeed.com";
const assetfeedDetectorPath = "/api/v1/ai-detector/checks";
// Texts the detector cannot score (too short) are not charged, so this probe only checks the key.
const assetfeedValidationText = "This is an AssetFeed API key validation request.";

type AssetfeedRequestPhase = "validate" | "execute";

export const assetfeedActionHandlers: ProviderActionHandlers<
  "assetfeed",
  ProviderRuntimeHandler<ApiKeyProviderContext>
> = {
  async detect_ai_text(input, context) {
    const payload = await requestAssetfeedDetector(context.apiKey, input.text, context, "execute");
    return normalizeDetectorPayload(payload);
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, assetfeedActionHandlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: assetfeedApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  defaultHeaders: { accept: "application/json" },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    await requestAssetfeedDetector(input.apiKey, assetfeedValidationText, { fetcher, signal }, "validate");
    return {
      profile: { displayName: "AssetFeed API Key" },
      metadata: { apiBaseUrl: assetfeedApiBaseUrl, validationEndpoint: assetfeedDetectorPath },
    };
  },
};

async function requestAssetfeedDetector(
  apiKey: string,
  text: unknown,
  context: ProviderRequestContext,
  phase: AssetfeedRequestPhase,
): Promise<unknown> {
  return runProviderRequest({ signal: context.signal, label: "AssetFeed" }, async (signal) => {
    const response = await context.fetcher(new URL(assetfeedDetectorPath, assetfeedApiBaseUrl), {
      method: "POST",
      headers: {
        "accept": "application/json",
        "authorization": `Bearer ${apiKey}`,
        "content-type": "application/json",
        "user-agent": providerUserAgent,
      },
      body: JSON.stringify({ text }),
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "AssetFeed returned invalid JSON",
    });
    if (!response.ok) {
      throw createAssetfeedError(response.status, payload, phase);
    }
    return payload;
  });
}

function normalizeDetectorPayload(payload: unknown): Record<string, unknown> {
  const data = optionalRecord(optionalRecord(payload)?.data);
  const status = optionalString(data?.status);
  if (!data || !status) {
    throw new ProviderRequestError(502, "AssetFeed response did not include a detector result");
  }
  if (status === "too_short") {
    throw new ProviderRequestError(400, "The text is too short. The detector needs at least 50 words.");
  }
  if (status === "unsupported_language") {
    throw new ProviderRequestError(400, "The detector supports English text only.");
  }
  if (status !== "ok") {
    throw new ProviderRequestError(400, `The detector could not score this text (${status}).`);
  }
  const windows = Array.isArray(data.windows) ? data.windows : [];
  return {
    aiFraction: optionalNumber(data.ai_fraction) ?? null,
    unsureFraction: optionalNumber(data.unsure_fraction) ?? null,
    verdict: optionalRawString(data.verdict) ?? null,
    words: optionalInteger(data.words) ?? null,
    segments: windows.flatMap((window) => {
      const record = optionalRecord(window);
      return record
        ? [
            {
              paragraphs: optionalPlainString(record.paragraphs),
              words: optionalInteger(record.words) ?? null,
              score: optionalNumber(record.score) ?? null,
              verdict: optionalRawString(record.verdict) ?? null,
            },
          ]
        : [];
    }),
    note: "Probabilistic estimate, not proof.",
  };
}

// The paragraph range may arrive as text or as a [start, end] pair.
function optionalPlainString(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  return Array.isArray(value) ? value.join("-") : null;
}

function createAssetfeedError(status: number, payload: unknown, phase: AssetfeedRequestPhase): ProviderRequestError {
  const message = extractAssetfeedErrorMessage(payload) ?? `AssetFeed request failed with status ${status}`;
  if (status === 429) {
    return new ProviderRequestError(429, message, payload);
  }
  if (status === 402) {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  if (phase === "validate" && status >= 400 && status < 500) {
    return new ProviderRequestError(400, message, payload);
  }
  if (status >= 400 && status < 500 && status !== 401 && status !== 403) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(status >= 500 ? 502 : status, message, payload);
}

function extractAssetfeedErrorMessage(payload: unknown): string | undefined {
  const record = optionalRecord(payload);
  return record ? (optionalString(record.message) ?? optionalString(record.error)) : undefined;
}
