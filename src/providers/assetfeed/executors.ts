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
  providerInputError,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  readProviderErrorBody,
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
    if (!response.ok) {
      throw createAssetfeedError(response.status, await readProviderErrorBody(response, "AssetFeed", signal), phase);
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "AssetFeed returned invalid JSON",
    });
    return payload;
  });
}

function normalizeDetectorPayload(payload: unknown): Record<string, unknown> {
  const data = optionalRecord(optionalRecord(payload)?.data);
  const status = optionalString(data?.status);
  if (!data || !status) {
    throw providerResponseError("AssetFeed response did not include a detector result");
  }
  if (status === "too_short") {
    throw providerInputError("The text is too short. The detector needs at least 50 words.");
  }
  if (status === "unsupported_language") {
    throw providerInputError("The detector supports English text only.");
  }
  if (status !== "ok") {
    throw providerInputError(`The detector could not score this text (${status}).`);
  }
  const windows = Array.isArray(data.windows) ? data.windows : [];
  return {
    aiFraction: detectorFraction(data.ai_fraction),
    unsureFraction: detectorFraction(data.unsure_fraction),
    verdict: optionalRawString(data.verdict) ?? null,
    words: optionalInteger(data.words) ?? null,
    segments: windows.flatMap((window) => {
      const record = optionalRecord(window);
      return record
        ? [
            {
              paragraphs: Array.isArray(record.paragraphs) ? record.paragraphs : null,
              words: optionalInteger(record.words) ?? null,
              score: detectorFraction(record.score),
              verdict: optionalRawString(record.verdict) ?? null,
            },
          ]
        : [];
    }),
    note: "Probabilistic estimate, not proof.",
  };
}

function detectorFraction(value: unknown): number | null {
  const fraction = optionalNumber(value);
  if (fraction != null && (fraction < 0 || fraction > 1)) {
    throw providerResponseError("AssetFeed returned a score outside the range 0 to 1");
  }
  return fraction ?? null;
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
  return (
    optionalString(optionalRecord(record?.error)?.message) ??
    optionalString(record?.message) ??
    optionalString(record?.error) ??
    optionalString(payload)
  );
}
