import type { CredentialValidationResult, TransitFileUpload } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import {
  base64Bytes,
  compactObject,
  optionalInteger,
  optionalRecord,
  optionalString,
  requiredRawString,
} from "../../core/cast.ts";
import { randomUUIDv7 } from "../../core/uuid-v7.ts";
import {
  parseProviderJsonBodyText,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderJsonBody,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

export const doubaoSpeechApiBaseUrl = "https://openspeech.bytedance.com/api/v3";
const ttsResourceId = "seed-tts-2.0";
const ttsFallbackResourceId = "seed-tts-1.0";
const ttsTimeoutMs = 180_000;
const wavHeaderBytes = 44;
const maxBufferedAudioBytes = 32 * 1024 * 1024;
const maxNdjsonLineChars = 16 * 1024 * 1024;
const sttResourceId = "volc.seedasr.auc";
const chunkCode = 0;
const successCode = 20000000;
const mutedCode = 20000003;
const textLimitExceededCode = 40402003;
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
  audioBytes?: Uint8Array<ArrayBuffer>;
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
    const sampleRate = optionalInteger(input.sampleRate) ?? (format === "ogg_opus" ? 48000 : 24000);
    if (!supportedSampleRates.has(sampleRate)) {
      throw providerInputError(`Unsupported Doubao Speech sample rate: ${sampleRate}`);
    }
    if (format === "ogg_opus" && sampleRate !== 48000) {
      throw providerInputError("Doubao Speech ogg_opus format only supports sampleRate 48000");
    }
    const speechRate = optionalInteger(input.speechRate);
    const loudnessRate = optionalInteger(input.loudnessRate);
    // Streaming WAV responses repeat RIFF headers across chunks (§2.2); request raw PCM and write one WAV header.
    const upstreamFormat = format === "wav" ? "pcm" : format;
    const body = {
      user: { uid: "oomol-connector" },
      req_params: {
        text,
        speaker: voice,
        audio_params: compactObject({
          format: upstreamFormat,
          sample_rate: sampleRate,
          speech_rate: speechRate,
          loudness_rate: loudnessRate,
        }),
      },
    };
    const maxAudioBytes = Math.min(context.transitFiles.maxBytes, maxBufferedAudioBytes);
    const headerBytes = format === "wav" ? wavHeaderBytes : 0;
    const maxDecodedBytes = maxAudioBytes - headerBytes;
    if (maxDecodedBytes <= 0) {
      throw new ProviderRequestError(413, `Doubao Speech audio exceeds ${maxAudioBytes} bytes`);
    }

    let parsed = await requestUnidirectionalTts(context, body, ttsResourceId, {
      maxAudioBytes,
      maxDecodedBytes,
      wrapAsWav: format === "wav",
      sampleRate,
    });
    if (parsed.retryWithFallback) {
      parsed = await requestUnidirectionalTts(context, body, ttsFallbackResourceId, {
        maxAudioBytes,
        maxDecodedBytes,
        wrapAsWav: format === "wav",
        sampleRate,
      });
    }
    if (parsed.retryWithFallback || !parsed.audioBytes) {
      throw providerInputError("Doubao Speech speaker does not match available resource IDs");
    }

    context.signal?.throwIfAborted();
    const audioBytes = parsed.audioBytes;
    const fileName = `doubao-speech-${randomUUIDv7()}.${meta.extension}`;
    let upload: TransitFileUpload;
    if (context.transitFiles.createFromStream) {
      const streamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(audioBytes);
          controller.close();
        },
      });
      upload = await context.transitFiles.createFromStream({
        body: streamBody,
        name: fileName,
        mimeType: meta.mimeType,
        signal: context.signal,
      });
    } else {
      const file = new File([audioBytes], fileName, { type: meta.mimeType });
      upload = await context.transitFiles.create(file);
      if (context.signal?.aborted) {
        await context.transitFiles.delete(upload.fileId).catch(() => {});
        context.signal.throwIfAborted();
      }
    }

    return compactObject({
      audioUrl: upload.downloadUrl,
      format,
      sampleRate,
      requestedTextLength: text.length,
      synthesizedTextLength: parsed.usageTextWords,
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

function isResourceMismatch(code: number | undefined, message: string | undefined): boolean {
  return code === internalErrorCode && typeof message === "string" && message.includes("resource ID is mismatched");
}

function writeWavHeader(view: DataView, pcmByteLength: number, sampleRate: number): void {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  view.setUint32(0, 0x52494646, false);
  view.setUint32(4, 36 + pcmByteLength, true);
  view.setUint32(8, 0x57415645, false);
  view.setUint32(12, 0x666d7420, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  view.setUint32(36, 0x64617461, false);
  view.setUint32(40, pcmByteLength, true);
}

interface TtsStreamLimits {
  maxAudioBytes: number;
  maxDecodedBytes: number;
  wrapAsWav: boolean;
  sampleRate: number;
}

async function readUnidirectionalTtsStream(
  response: Response,
  limits: TtsStreamLimits,
  signal?: AbortSignal,
): Promise<ParsedTtsStream> {
  const chunks: Uint8Array[] = [];
  let totalAudioBytes = 0;
  let completed = false;
  let usageTextWords: number | undefined;

  const processLine = (rawLine: string): ParsedTtsStream | undefined => {
    const line = rawLine.trim();
    if (!line) return undefined;
    let frame: Record<string, unknown>;
    try {
      frame = requiredResponseRecord(JSON.parse(line), "TTS stream frame");
    } catch (error) {
      if (error instanceof ProviderRequestError) throw error;
      throw providerResponseError("Doubao Speech returned invalid NDJSON frame");
    }
    const code = optionalInteger(frame.code);
    if (code === chunkCode) {
      if (frame.data !== undefined && frame.data !== null) {
        if (typeof frame.data !== "string") {
          throw providerResponseError("Doubao Speech audio chunk data must be a base64 string");
        }
        if (frame.data.length > 0) {
          const decoded = base64Bytes(frame.data, "frame.data", providerResponseError);
          totalAudioBytes += decoded.byteLength;
          if (totalAudioBytes > limits.maxDecodedBytes) {
            throw new ProviderRequestError(413, `Doubao Speech audio exceeds ${limits.maxAudioBytes} bytes`);
          }
          chunks.push(decoded);
        }
      }
      return undefined;
    }
    if (code === successCode) {
      completed = true;
      const usage = optionalRecord(frame.usage);
      const words = optionalInteger(usage?.text_words);
      if (words !== undefined && words >= 0) usageTextWords = words;
      return undefined;
    }
    const message = optionalString(frame.message) ?? "Doubao Speech TTS request failed";
    if (isResourceMismatch(code, message)) {
      return { retryWithFallback: true };
    }
    throw speechCodeError(code, message);
  };

  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        signal?.throwIfAborted();
        if (value && value.byteLength > 0) {
          buffer += decoder.decode(value, { stream: true });
        }
        if (done) {
          buffer += decoder.decode();
        }
        let newlineIndex = buffer.indexOf("\n");
        while (newlineIndex !== -1) {
          const rawLine = buffer.slice(0, newlineIndex);
          buffer = buffer.slice(newlineIndex + 1);
          if (rawLine.length > maxNdjsonLineChars) {
            throw new ProviderRequestError(413, "Doubao Speech NDJSON frame exceeded maximum length");
          }
          const early = processLine(rawLine);
          if (early) {
            await reader.cancel().catch(() => {});
            return early;
          }
          newlineIndex = buffer.indexOf("\n");
        }
        if (buffer.length > maxNdjsonLineChars) {
          throw new ProviderRequestError(413, "Doubao Speech NDJSON frame exceeded maximum length");
        }
        if (done) {
          if (buffer.trim()) {
            const early = processLine(buffer);
            if (early) return early;
          }
          break;
        }
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  if (!completed) throw providerResponseError("Doubao Speech TTS stream ended before completion");
  if (totalAudioBytes === 0) throw providerResponseError("Doubao Speech returned empty audio");

  const headerBytes = limits.wrapAsWav ? wavHeaderBytes : 0;
  const audioBytes = new Uint8Array(new ArrayBuffer(headerBytes + totalAudioBytes));
  if (limits.wrapAsWav) {
    writeWavHeader(new DataView(audioBytes.buffer), totalAudioBytes, limits.sampleRate);
  }
  let offset = headerBytes;
  for (const chunk of chunks) {
    audioBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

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
  limits: TtsStreamLimits,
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
          "x-control-require-usage-tokens-return": "text_words",
        }),
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        const text = await readProviderTextBody(response, "Doubao Speech error response", 1024 * 1024, signal);
        const payload = parseProviderJsonBodyText(text, {
          emptyBody: {},
          invalidJsonMessage: "Doubao Speech returned an invalid JSON response",
          invalidJsonFallback: () => ({}),
        });
        const record = optionalRecord(payload);
        const rawHeaderCode = optionalString(response.headers.get("x-api-status-code"));
        const headerCode = rawHeaderCode !== undefined ? optionalInteger(Number(rawHeaderCode)) : undefined;
        const code = headerCode ?? optionalInteger(record?.code);
        const message = optionalString(response.headers.get("x-api-message")) ?? optionalString(record?.message);
        if (isResourceMismatch(code, message)) {
          return { retryWithFallback: true };
        }
        throw httpError(response.status, payload);
      }
      return readUnidirectionalTtsStream(response, limits, signal);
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
    code === textLimitExceededCode ||
    code === 45000001 ||
    code === 45000002 ||
    code === 45000151
  )
    return new ProviderRequestError(400, message, details, "invalid_input");
  if (code === 40000003 || code === 45000000) {
    const lower = message.toLowerCase();
    if (lower.includes("quota") || lower.includes("concurrency")) {
      return new ProviderRequestError(429, message, details);
    }
    if (code === 40000003) {
      return new ProviderRequestError(400, message, details, "invalid_input");
    }
    return new ProviderRequestError(502, message, details);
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
