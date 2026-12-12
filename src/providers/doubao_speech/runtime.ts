import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { Buffer } from "node:buffer";
import { compactObject, optionalInteger, optionalRecord, optionalString, requiredRawString } from "../../core/cast.ts";
import { readBoundedResponseBytes } from "../../core/request.ts";
import { randomUUIDv7 } from "../../core/uuid-v7.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

export const doubaoSpeechApiBaseUrl = "https://openspeech.bytedance.com/api/v3";
const ttsResourceId = "seed-tts-2.0";
const ttsFallbackResourceId = "seed-tts-1.0";
const ttsTimeoutMs = 180_000;
const sttResourceId = "volc.seedasr.auc";
const chunkCode = 0;
const successCode = 20000000;
const mutedCode = 20000003;
const internalErrorCode = 55000000;

const ttsFormatMeta: Record<string, { extension: string; mimeType: string }> = {
  mp3: { extension: "mp3", mimeType: "audio/mpeg" },
  wav: { extension: "wav", mimeType: "audio/wav" },
  pcm: { extension: "pcm", mimeType: "audio/pcm" },
  ogg_opus: { extension: "ogg", mimeType: "audio/ogg" },
};
const supportedSampleRates = new Set([8000, 16000, 22050, 24000, 32000, 44100, 48000]);

interface ParsedTtsStream {
  retryWithFallback: boolean;
  audioBytes?: Uint8Array;
  usageTextWords?: number;
}

export const doubaoSpeechActionHandlers: ProviderActionHandlers<
  "doubao_speech",
  ProviderRuntimeHandler<ApiKeyProviderContext>
> = {
  async generate_speech(input, context): Promise<unknown> {
    if (!context.transitFiles) {
      throw new ProviderRequestError(500, "generate_speech requires transit file storage");
    }
    const text = requiredInputString(input.text, "text");
    const voice = requiredInputString(input.voice, "voice");
    const format = optionalString(input.format) ?? "mp3";
    const meta = ttsFormatMeta[format];
    if (!meta) {
      throw providerInputError(`Unsupported Doubao Speech audio format: ${format}`);
    }
    const sampleRate = optionalInteger(input.sampleRate) ?? 24000;
    if (!supportedSampleRates.has(sampleRate)) {
      throw providerInputError(`Unsupported Doubao Speech sample rate: ${sampleRate}`);
    }
    const speechRate = optionalInteger(input.speechRate);
    const loudnessRate = optionalInteger(input.loudnessRate);
    const body = {
      user: { uid: "oomol-connector" },
      req_params: {
        text,
        speaker: voice,
        audio_params: compactObject({
          format,
          sample_rate: sampleRate,
          speech_rate: speechRate,
          loudness_rate: loudnessRate,
        }),
      },
    };
    const maxBytes = context.transitFiles.maxBytes;
    const maxResponseBytes = Math.ceil((maxBytes * 4) / 3) + 4 * 1024 * 1024;
    let parsed = await requestUnidirectionalTts(context, body, ttsResourceId, maxResponseBytes);
    if (parsed.retryWithFallback) {
      parsed = await requestUnidirectionalTts(context, body, ttsFallbackResourceId, maxResponseBytes);
    }
    if (parsed.retryWithFallback || !parsed.audioBytes) {
      throw providerInputError("Doubao Speech speaker does not match available resource IDs");
    }
    const audioBytes = format === "wav" ? fixStreamingWavHeader(parsed.audioBytes) : parsed.audioBytes;
    if (audioBytes.byteLength > maxBytes) {
      throw new ProviderRequestError(413, `Doubao Speech audio exceeds ${maxBytes} bytes`);
    }
    const file = new File([Uint8Array.from(audioBytes).buffer], `doubao-speech-${randomUUIDv7()}.${meta.extension}`, {
      type: meta.mimeType,
    });
    const upload = await context.transitFiles.create(file);
    return compactObject({
      audioUrl: upload.downloadUrl,
      format,
      sampleRate,
      requestedTextLength: text.length,
      synthesizedTextLength: parsed.usageTextWords ?? text.length,
    });
  },
  async submit_stt(input, context): Promise<unknown> {
    const taskId = randomUUIDv7();
    await requestStt(
      context,
      "auc/bigmodel/submit",
      {
        user: { uid: "oomol-connector" },
        audio: {
          url: requiredInputString(input.audioUrl, "audioUrl"),
          format: requiredInputString(input.format, "format"),
        },
        request: compactObject({
          model_name: "bigmodel",
          enable_itn: true,
          enable_punc: true,
          enable_ddc: true,
          show_utterances: true,
          enable_speaker_info: input.enableSpeakerInfo === true,
          language: optionalString(input.language),
        }),
      },
      { requestId: taskId, resourceId: sttResourceId, sequence: "-1" },
    );
    return { taskId };
  },
  async get_stt(input, context): Promise<unknown> {
    const taskId = requiredInputString(input.taskId, "taskId");
    const response = await requestStt(
      context,
      "auc/bigmodel/query",
      {},
      { requestId: taskId, resourceId: sttResourceId },
    );
    if (response.statusCode === 20000001 || response.statusCode === 20000002) return { taskId, state: "processing" };
    // No speech is a terminal result: https://docs.volcengine.com/docs/doubao-voice/error-code-query
    if (response.statusCode === mutedCode) {
      return { taskId, state: "failed", error: { code: response.statusCode, message: response.message } };
    }
    const body = requiredResponseRecord(response.payload, "STT query response");
    const result = requiredResponseRecord(body.result, "STT query result");
    const utterances = Array.isArray(result.utterances)
      ? result.utterances.map((item) => {
          const utterance = requiredResponseRecord(item, "STT utterance");
          return {
            text: requiredRawString(utterance.text, "utterance.text", providerResponseError),
            startTime: optionalInteger(utterance.start_time) ?? 0,
            endTime: optionalInteger(utterance.end_time) ?? 0,
          };
        })
      : undefined;
    const audioInfo = optionalRecord(body.audio_info);
    return compactObject({
      taskId,
      state: "succeeded",
      text: requiredRawString(result.text, "result.text", providerResponseError),
      utterances,
      duration: optionalInteger(audioInfo?.duration),
    });
  },
};

export async function validateDoubaoSpeechCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const context = { apiKey, fetcher, signal };
  await requestStt(
    context,
    "auc/bigmodel/query",
    {},
    {
      requestId: randomUUIDv7(),
      resourceId: sttResourceId,
    },
  ).catch((error: unknown) => {
    if (!(error instanceof ProviderRequestError) || error.code !== "invalid_input") throw error;
  });
  return {
    profile: { accountId: "doubao_speech:app_key", displayName: "Doubao Speech APP Key" },
    metadata: { apiBaseUrl: doubaoSpeechApiBaseUrl },
  };
}

interface RequestHeaders {
  requestId: string;
  resourceId: string;
  sequence?: string;
}

function isResourceMismatch(code: number | undefined, message: string | undefined, resourceId: string): boolean {
  return (
    resourceId === ttsResourceId &&
    code === internalErrorCode &&
    typeof message === "string" &&
    message.includes("resource ID is mismatched")
  );
}

// Volcengine unidirectional WAV streams emit 0xFFFFFFFF placeholder sizes in RIFF and data headers.
function fixStreamingWavHeader(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 44) return bytes;
  const view = Buffer.from(bytes);
  if (view.subarray(0, 4).toString("ascii") !== "RIFF" || view.subarray(8, 12).toString("ascii") !== "WAVE") {
    return bytes;
  }
  const patched = Buffer.from(view);
  if (patched.readUInt32LE(4) === 0xffffffff) {
    patched.writeUInt32LE(patched.byteLength - 8, 4);
  }
  let offset = 12;
  while (offset + 8 <= patched.byteLength) {
    const chunkId = patched.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = patched.readUInt32LE(offset + 4);
    if (chunkId === "data") {
      if (chunkSize === 0xffffffff) {
        patched.writeUInt32LE(patched.byteLength - offset - 8, offset + 4);
      }
      break;
    }
    if (chunkSize === 0xffffffff) break;
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return patched;
}

function parseUnidirectionalNdjson(rawText: string, resourceId: string): ParsedTtsStream {
  const chunks: Buffer[] = [];
  let completed = false;
  let usageTextWords: number | undefined;

  for (const rawLine of rawText.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    let frame: Record<string, unknown>;
    try {
      frame = requiredResponseRecord(JSON.parse(line), "TTS stream frame");
    } catch (error) {
      if (error instanceof ProviderRequestError) throw error;
      throw providerResponseError("Doubao Speech returned invalid NDJSON frame");
    }
    const code = optionalInteger(frame.code);
    if (code === chunkCode) {
      if (typeof frame.data === "string" && frame.data.length > 0) {
        chunks.push(Buffer.from(frame.data, "base64"));
      }
      continue;
    }
    if (code === successCode) {
      completed = true;
      const usage = optionalRecord(frame.usage);
      const words = optionalInteger(usage?.text_words);
      if (words !== undefined && words > 0) usageTextWords = words;
      continue;
    }
    const message = optionalString(frame.message) ?? "Doubao Speech TTS request failed";
    if (isResourceMismatch(code, message, resourceId)) {
      return { retryWithFallback: true };
    }
    throw speechCodeError(code, message);
  }

  if (!completed) throw providerResponseError("Doubao Speech TTS stream ended before completion");
  const audioBytes = Buffer.concat(chunks);
  if (audioBytes.byteLength === 0) throw providerResponseError("Doubao Speech returned empty audio");
  return {
    retryWithFallback: false,
    audioBytes,
    usageTextWords,
  };
}

async function requestUnidirectionalTts(
  context: ApiKeyProviderContext,
  body: Record<string, unknown>,
  resourceId: string,
  maxResponseBytes: number,
): Promise<ParsedTtsStream> {
  context.signal?.throwIfAborted();
  return runProviderRequest(
    { label: "Doubao Speech", signal: context.signal, timeoutMs: ttsTimeoutMs },
    async (signal) => {
      const response = await context.fetcher(new URL("tts/unidirectional", `${doubaoSpeechApiBaseUrl}/`), {
        method: "POST",
        headers: compactHeaders({
          "accept": "application/json",
          "content-type": "application/json",
          "user-agent": providerUserAgent,
          "x-api-key": context.apiKey,
          "x-api-resource-id": resourceId,
          "x-api-request-id": randomUUIDv7(),
        }),
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        const payload = await readProviderJsonBody(response, {
          emptyBody: {},
          invalidJsonMessage: "Doubao Speech returned an invalid JSON response",
        });
        const record = optionalRecord(payload);
        const code = optionalInteger(
          response.headers.get("x-api-status-code") ? Number(response.headers.get("x-api-status-code")) : record?.code,
        );
        const message = response.headers.get("x-api-message") ?? optionalString(record?.message);
        if (isResourceMismatch(code, message, resourceId)) {
          return { retryWithFallback: true };
        }
        throw httpError(response.status, payload);
      }
      const rawBytes = await readBoundedResponseBytes(response, {
        maxBytes: maxResponseBytes,
        fieldName: "response",
        createError: providerResponseError,
        signal,
      });
      return parseUnidirectionalNdjson(new TextDecoder().decode(rawBytes), resourceId);
    },
  );
}

async function requestStt(
  context: ApiKeyProviderContext,
  path: string,
  body: Record<string, unknown>,
  headers: RequestHeaders,
): Promise<{ payload: unknown; statusCode: number; message: string }> {
  const { response, payload } = await requestAndReadJson(context, path, body, headers);
  if (!response.ok) throw httpError(response.status, payload);
  const statusCode = Number(response.headers.get("x-api-status-code"));
  if (!Number.isInteger(statusCode)) throw providerResponseError("Doubao Speech returned no X-Api-Status-Code header");
  const message =
    response.headers.get("x-api-message") ??
    optionalString(optionalRecord(payload)?.message) ??
    (statusCode === mutedCode ? "No valid speech in audio" : "Doubao Speech request failed");
  const mutedResult = path === "auc/bigmodel/query" && statusCode === mutedCode;
  if (!mutedResult && (statusCode < successCode || statusCode > 20000002)) throw speechCodeError(statusCode, message);
  return { payload, statusCode, message };
}

async function requestAndReadJson(
  context: ApiKeyProviderContext,
  path: string,
  body: Record<string, unknown>,
  headers: RequestHeaders,
): Promise<{ response: Response; payload: unknown }> {
  context.signal?.throwIfAborted();
  return runProviderRequest({ label: "Doubao Speech", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(new URL(path, `${doubaoSpeechApiBaseUrl}/`), {
      method: "POST",
      headers: compactHeaders({
        "accept": "application/json",
        "content-type": "application/json",
        "user-agent": providerUserAgent,
        "x-api-key": context.apiKey,
        "x-api-resource-id": headers.resourceId,
        "x-api-request-id": headers.requestId,
        "x-api-sequence": headers.sequence,
      }),
      body: JSON.stringify(body),
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: {},
      invalidJsonMessage: "Doubao Speech returned an invalid JSON response",
    });
    return { response, payload };
  });
}

function speechCodeError(code: number | undefined, message: string): ProviderRequestError {
  const details = compactObject({ code });
  if (
    code === 40000000 ||
    code === 40000001 ||
    code === 40000002 ||
    code === 45000001 ||
    code === 45000002 ||
    code === 45000151
  )
    return new ProviderRequestError(400, message, details, "invalid_input");
  if (code === 40000003) {
    const lower = message.toLowerCase();
    if (lower.includes("quota") || lower.includes("concurrency")) {
      return new ProviderRequestError(429, message, details);
    }
    return new ProviderRequestError(400, message, details, "invalid_input");
  }
  if (code === 55000031) return new ProviderRequestError(429, message, details);
  return new ProviderRequestError(502, message, details);
}

function httpError(status: number, payload: unknown): ProviderRequestError {
  const record = optionalRecord(payload);
  const message = optionalString(record?.message) ?? `Doubao Speech request failed with HTTP ${status}`;
  if (status === 400 || status === 404 || status === 422)
    return new ProviderRequestError(status === 404 ? 404 : 400, message, { status }, "invalid_input");
  if (status === 429) return new ProviderRequestError(429, message, { status });
  return new ProviderRequestError(status >= 500 ? 502 : status, message, { status });
}

function compactHeaders(input: Record<string, string | undefined>): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(input)) if (value !== undefined) headers.set(key, value);
  return headers;
}
