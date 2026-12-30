import type { OAuthProviderContext } from "../provider-executors.ts";

import { setTimeout as delay } from "node:timers/promises";
import { looseArray, optionalInteger, optionalRecord, optionalString, recordOrEmpty } from "../../core/cast.ts";
import { hasPathTraversalSegment } from "../../core/request.ts";
import {
  ProviderDispatchRequestError,
  ProviderRequestError,
  defaultProviderRequestTimeoutMs,
  parseProviderJsonBodyText,
  providerInputError,
  readRetryAfterSeconds,
  runProviderRequest,
} from "../provider-runtime.ts";
import { microsoftGraphText } from "./microsoft-graph.ts";

interface GraphOperation {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
}

interface GraphResult {
  status?: number;
  body?: unknown;
  retryAfterSeconds?: number;
  code?: string;
}

const maxBatchTimeoutMs = 5 * 60_000;
const maxRetries = 2;
const maxRetrySeconds = 5;

/**
 * Send provider-built operations only. Graph correlates unordered responses by
 * id, not position. Project each chunk immediately so mutations don't accumulate
 * full reply bodies, and never replay a write whose outcome is uncertain.
 */
export async function microsoftGraphBatch<T>(
  context: OAuthProviderContext,
  operations: GraphOperation[],
  project: (result: GraphResult, index: number) => T,
): Promise<T[]> {
  const requests = operations.map(({ method, url, headers, body }, index) => {
    if (!/^\/[a-zA-Z0-9]/.test(url) || /[\\#\r\n]/.test(url) || hasPathTraversalSegment(url)) {
      throw providerInputError("A Graph batch requires relative resource URLs.");
    }
    return {
      id: String(index + 1),
      method,
      url,
      headers: body === undefined ? headers : { ...headers, "Content-Type": "application/json" },
      body,
    };
  });
  const label = "Microsoft Graph batch";
  // Outlook move and PATCH return entire messages. Neither endpoint documents
  // a projection option, so limit how many full replies share one body cap.
  const batchSize = requests.some(({ method }) => method === "POST" || method === "PATCH") ? 10 : 20;
  // Serial envelopes share a bounded overall deadline, not the 30-second
  // timeout that still applies independently to each Graph request.
  const timeoutMs = Math.min(
    maxBatchTimeoutMs,
    Math.ceil(requests.length / batchSize) * defaultProviderRequestTimeoutMs,
  );
  return runProviderRequest({ label, signal: context.signal, timeoutMs }, async (signal) => {
    const results = requests.map((_, index) => project({ code: "NotAttempted" }, index));
    for (let offset = 0; offset < requests.length; offset += batchSize) {
      let pending = requests.slice(offset, offset + batchSize);
      for (let attempt = 0; pending.length; attempt++) {
        if (signal.aborted && !context.signal?.aborted) return results;
        signal.throwIfAborted();
        let responses: Map<string, GraphResult>;
        try {
          const text = await microsoftGraphText("$batch", {
            accessToken: context.accessToken,
            fetcher: context.fetcher,
            signal,
            label,
            allowNextLink: (path) => path === "/v1.0/$batch",
            body: { requests: pending },
          });
          responses = indexResponses(
            parseProviderJsonBodyText(text, {
              emptyBody: null,
              invalidJsonMessage: "Invalid Microsoft Graph batch response.",
              invalidJsonStatus: 502,
            }),
          );
        } catch (error) {
          if (
            context.signal?.aborted ||
            error instanceof ProviderDispatchRequestError ||
            !(error instanceof ProviderRequestError)
          ) {
            throw error;
          }
          const retryAfterSeconds = optionalInteger(optionalRecord(error.details)?.retryAfterSeconds);
          const wait = retryAfterSeconds ?? 2 ** attempt;
          // An envelope 429 says nothing about which writes took effect. Only
          // retry whole envelopes of reads; a per-item 429 is handled below.
          const throttledWrite = error.status === 429 && pending.some(({ method }) => method !== "GET");
          if (error.status === 429 && !throttledWrite && attempt < maxRetries && wait <= maxRetrySeconds) {
            if (wait) await waitForRetry(wait, signal);
            continue;
          }
          // A rejected envelope is not a set of failed operations. Preserve
          // the standard provider error if no earlier item has completed.
          const rejected =
            !throttledWrite &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 413 &&
            error.status !== 408;
          if (rejected && !offset && pending.length === Math.min(batchSize, requests.length)) throw error;
          const result = rejected
            ? { status: error.status, code: "BatchRejected", retryAfterSeconds }
            : { code: "UnknownBatchResult", retryAfterSeconds };
          for (const { id } of pending) {
            const index = Number(id) - 1;
            results[index] = project(result, index);
          }
          return results;
        }

        const throttled = [];
        let waitSeconds = 0;
        for (const request of pending) {
          const index = Number(request.id) - 1;
          const response = responses.get(request.id) ?? { code: "UnknownBatchResult" };
          results[index] = project(response, index);
          if (response.status === 429) {
            throttled.push(request);
            waitSeconds = Math.max(waitSeconds, response.retryAfterSeconds ?? 2 ** attempt);
          }
        }
        if (!responses.size) return results;
        if (!throttled.length) break;
        if (attempt >= maxRetries || waitSeconds > maxRetrySeconds) return results;
        if (waitSeconds) await waitForRetry(waitSeconds, signal);
        pending = throttled;
      }
    }
    return results;
  });
}

// The loop distinguishes caller cancellation from expiry of the overall
// request budget, which should preserve already completed operations.
async function waitForRetry(seconds: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(seconds * 1000, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

function indexResponses(payload: unknown): Map<string, GraphResult> {
  const indexed = new Map<string, GraphResult>();
  for (const row of looseArray(optionalRecord(payload)?.responses)) {
    const response = recordOrEmpty(row);
    const id = optionalString(response.id);
    if (!id) continue;
    const status = optionalInteger(response.status);
    if (indexed.has(id) || !status || status < 200 || status > 599) {
      indexed.set(id, { code: "UnknownBatchResult" });
      continue;
    }
    const result: GraphResult = { status, body: response.body };
    if (status >= 300) {
      result.code = optionalString(optionalRecord(optionalRecord(response.body)?.error)?.code);
      if (status === 429 || status === 503) {
        const header = Object.entries(recordOrEmpty(response.headers)).find(
          ([name]) => name.toLowerCase() === "retry-after",
        );
        const value = header?.[1];
        if (typeof value === "string" && /^[\x20-\x7e]+$/.test(value)) {
          result.retryAfterSeconds = readRetryAfterSeconds(new Headers({ "retry-after": value }));
        }
      }
    }
    indexed.set(id, result);
  }
  return indexed;
}
