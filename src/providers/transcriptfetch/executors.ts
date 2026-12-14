import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { compactObject, optionalBoolean, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  defaultProviderRequestTimeoutMs,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  readProviderJsonBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "transcriptfetch";
const apiBaseUrl = "https://transcriptfetch.com/api/v2";

/** TranscriptFetch holds a transcript request open for up to 45 seconds before answering with a job. */
const firstRequestTimeoutMs = 60_000;
/** How long a queued transcription job is polled before the action gives up, and how often. */
const jobWaitMs = 120_000;
const jobPollIntervalMs = 3_000;
const jobIdPattern = /^[A-Za-z0-9_-]{1,100}$/;

type Handler = ProviderRuntimeHandler<ApiKeyProviderContext>;
type RequestPhase = "validate" | "execute";

interface TranscriptfetchRequest {
  method: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
}

/** A TranscriptFetch answer read from its envelope. */
interface TranscriptfetchAnswer {
  status: number;
  envelope: Record<string, unknown>;
  data: Record<string, unknown>;
  meta: TranscriptfetchMeta;
}

interface TranscriptfetchMeta {
  requestId: string;
  creditsSpent: number;
  creditsRemaining: number | null;
}

const transcriptfetchActionHandlers: ProviderActionHandlers<"transcriptfetch", Handler> = {
  async get_credits(_input, context) {
    const { data, meta } = await transcriptfetchCall({ method: "GET", path: "/me" }, context);
    return {
      creditsRemaining: optionalInteger(data.credits) ?? null,
      userId: optionalString(data.user_id) ?? null,
      meta,
    };
  },
  async get_transcript(input, context) {
    const timestamps = optionalBoolean(input.timestamps) ?? false;
    const { data, meta } = await transcriptfetchCall(
      {
        method: "POST",
        path: "/transcripts/video",
        body: compactObject({
          video: requiredInputString(input.video, "video"),
          language: optionalString(input.language),
          mode: optionalString(input.mode),
          // Segments double the size of an answer, so they are opt-in here although the API sends them by default.
          timestamps,
        }),
      },
      context,
    );
    // A finished job always carries segments, so the opt-in is enforced here for both paths.
    if (!timestamps) {
      const { segments: _segments, ...withoutSegments } = data;
      return { transcript: withoutSegments, meta };
    }
    return { transcript: data, meta };
  },
  async search_videos(input, context) {
    const { data, meta } = await transcriptfetchCall(
      {
        method: "POST",
        path: "/transcripts/search",
        body: compactObject({
          query: requiredInputString(input.query, "query"),
          platform: optionalString(input.platform),
          upload_date: optionalString(input.upload_date),
          duration: optionalString(input.duration),
          limit: optionalInteger(input.limit),
          cursor: optionalString(input.cursor),
        }),
      },
      context,
    );
    return videoList(data, meta, "search_videos");
  },
  async list_channel_videos(input, context) {
    const { data, meta } = await transcriptfetchCall(
      {
        method: "POST",
        path: "/transcripts/channel",
        body: compactObject({
          channel: requiredInputString(input.channel, "channel"),
          limit: optionalInteger(input.limit),
          cursor: optionalString(input.cursor),
        }),
      },
      context,
    );
    return videoList(data, meta, "list_channel_videos");
  },
  async list_playlist_videos(input, context) {
    const { data, meta } = await transcriptfetchCall(
      {
        method: "POST",
        path: "/transcripts/playlist",
        body: compactObject({
          playlist: requiredInputString(input.playlist, "playlist"),
          limit: optionalInteger(input.limit),
          cursor: optionalString(input.cursor),
        }),
      },
      context,
    );
    return videoList(data, meta, "list_playlist_videos");
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, transcriptfetchActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const { data, meta } = await transcriptfetchCall(
      { method: "GET", path: "/me" },
      { apiKey: input.apiKey, fetcher, signal },
      "validate",
    );
    const userId = optionalString(data.user_id);
    return {
      profile: {
        accountId: userId ? `transcriptfetch:user:${userId}` : "transcriptfetch-api-key",
        displayName: userId ? `TranscriptFetch ${userId}` : "TranscriptFetch API Key",
      },
      metadata: {
        apiBaseUrl,
        validationEndpoint: "/me",
        creditsRemaining: meta.creditsRemaining,
      },
    };
  },
};

/** Shape one page of a listing from `data.videos` and `data.next_cursor`. */
function videoList(data: Record<string, unknown>, meta: TranscriptfetchMeta, action: string) {
  if (!Array.isArray(data.videos)) {
    throw providerResponseError(`TranscriptFetch ${action} returned no list of videos`);
  }
  const cursor = optionalString(data.next_cursor) ?? null;
  return {
    platform: optionalString(data.platform) ?? null,
    videos: data.videos,
    cursor,
    hasMore: cursor !== null,
    notice: optionalString(data.notice) ?? null,
    meta,
  };
}

/**
 * Call TranscriptFetch and return the finished answer.
 *
 * A transcript that needs audio transcription may be answered with HTTP 202
 * and a job. That job is polled here, for free, until it finishes or the wait
 * budget runs out, so an action never hands a job back as if it were the result.
 */
async function transcriptfetchCall(
  request: TranscriptfetchRequest,
  context: ApiKeyProviderContext,
  phase: RequestPhase = "execute",
): Promise<TranscriptfetchAnswer> {
  const first = await transcriptfetchFetch(request, context, phase, firstRequestTimeoutMs);
  if (first.status !== 202) {
    return first;
  }

  const jobId = optionalString(first.envelope.job_id) ?? "";
  if (!jobIdPattern.test(jobId)) {
    throw providerResponseError("TranscriptFetch queued a job without a usable job id");
  }
  const jobPath = `/transcripts/jobs/${jobId}`;
  const startedAt = Date.now();
  const remainingMs = (): number => jobWaitMs - (Date.now() - startedAt);
  const stillRunning = (): ProviderRequestError =>
    new ProviderRequestError(
      504,
      `TranscriptFetch job ${jobId} was still running after ${Math.round(jobWaitMs / 1000)} seconds`,
      { jobId, pollUrl: `${apiBaseUrl}${jobPath}` },
    );
  for (;;) {
    if (remainingMs() <= 0 || context.signal?.aborted) {
      throw stillRunning();
    }
    await sleep(Math.min(jobPollIntervalMs, remainingMs()), context.signal);
    // The sleep may have used up the budget, and a poll must not outlive what is left of it.
    const remaining = remainingMs();
    if (remaining <= 0 || context.signal?.aborted) {
      throw stillRunning();
    }
    let poll: TranscriptfetchAnswer;
    try {
      poll = await transcriptfetchFetch(
        { method: "GET", path: jobPath },
        context,
        phase,
        Math.min(defaultProviderRequestTimeoutMs, remaining),
      );
    } catch (error) {
      // A poll that timed out says nothing about the job: try again while the budget lasts.
      if (error instanceof ProviderRequestError && error.status === 504) {
        continue;
      }
      if (error instanceof ProviderRequestError && error.status === 429) {
        throw new ProviderRequestError(
          error.status,
          error.message,
          { ...optionalRecord(error.details), jobId, pollUrl: apiBaseUrl + jobPath },
          error.code,
        );
      }
      throw error;
    }
    const status = optionalString(poll.envelope.status);
    if (status === "processing") {
      continue;
    }
    if (status === "failed") {
      throw jobFailure(poll.envelope);
    }
    if (status !== "completed" || poll.data.kind !== "transcript") {
      throw providerResponseError("TranscriptFetch returned a job answer that is neither running nor finished");
    }
    return poll;
  }
}

/** Wait, ending early when the caller gives up. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = globalThis.setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** Send one request and read its envelope. */
async function transcriptfetchFetch(
  request: TranscriptfetchRequest,
  context: ApiKeyProviderContext,
  phase: RequestPhase,
  timeoutMs?: number,
): Promise<TranscriptfetchAnswer> {
  return runProviderRequest({ label: "TranscriptFetch", signal: context.signal, timeoutMs }, async (signal) => {
    const headers: Record<string, string> = {
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    };
    if (request.body) {
      headers["content-type"] = "application/json";
    }
    const response = await context.fetcher(`${apiBaseUrl}${request.path}`, {
      method: request.method,
      headers,
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal,
    });
    if (!response.ok) {
      // An error is classified by its status even when a proxy or gateway answered without JSON.
      const payload = await readProviderJsonBody(response, {
        emptyBody: "",
        trimEmptyBody: false,
        invalidJsonMessage: "TranscriptFetch returned invalid JSON",
        invalidJsonFallback: (text) => text.slice(0, 500),
      });
      throw transcriptfetchRequestError(response, optionalRecord(payload), payload, phase);
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: "",
      trimEmptyBody: false,
      invalidJsonMessage: "TranscriptFetch returned invalid JSON",
    });
    const envelope = optionalRecord(payload);
    if (!envelope) {
      throw providerResponseError("TranscriptFetch returned an answer that is not an object");
    }
    const data = optionalRecord(envelope.data);
    // A job envelope (it has a `status`) carries data only once it is completed; every other success must.
    if (!data && optionalString(envelope.status) === undefined) {
      throw providerResponseError("TranscriptFetch returned an answer without a data object");
    }
    const usage = optionalRecord(envelope.usage);
    return {
      status: response.status,
      envelope,
      data: data ?? {},
      meta: {
        requestId: optionalString(envelope.request_id) ?? "",
        creditsSpent: optionalInteger(usage?.credits_spent) ?? 0,
        creditsRemaining: optionalInteger(usage?.balance) ?? null,
      },
    };
  });
}

/**
 * Turn a TranscriptFetch error answer, `{ ok: false, error: { code, number, message } }`,
 * into the execution error the runtime can express.
 */
function transcriptfetchRequestError(
  response: Response,
  envelope: Record<string, unknown> | undefined,
  payload: unknown,
  phase: RequestPhase,
): ProviderRequestError {
  const status = response.status;
  const error = optionalRecord(envelope?.error);
  const message = optionalString(error?.message) ?? `TranscriptFetch request failed with HTTP ${status}`;
  // A 429 or 503 carries Retry-After, which the runtime reads from details.retryAfterSeconds.
  const details = withRetryAfterSeconds(response, error ?? payload);
  if (status === 402) {
    return new ProviderRequestError(402, message, details, "insufficient_credit");
  }
  if (status === 401 && error?.code === "unauthorized") {
    return new ProviderRequestError(
      phase === "validate" ? 400 : 401,
      message,
      details,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  }
  if (status === 401 || status === 403) {
    return new ProviderRequestError(status, message, details, "provider_error");
  }
  return new ProviderRequestError(status >= 500 ? 502 : status, message, details);
}

/** The error a job that ended in `failed` carries, in the same block a failed request would have. */
function jobFailure(envelope: Record<string, unknown>): ProviderRequestError {
  const error = optionalRecord(envelope.error);
  const message = optionalString(error?.message) ?? "TranscriptFetch could not finish the transcription";
  const number = optionalInteger(error?.number) ?? 5000;
  if (optionalString(error?.code) === "insufficient_credits") {
    return new ProviderRequestError(402, message, error, "insufficient_credit");
  }
  // The thousands digit of the number is the family: 5 and 9 are on TranscriptFetch's side.
  return new ProviderRequestError(number >= 5000 ? 502 : 422, message, error);
}
