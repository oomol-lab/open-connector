import type { GmailActionContext } from "./api.ts";
import type { GmailMessageResource } from "./message.ts";

import { optionalNumberLike, optionalRecord, optionalString, requiredStringArray } from "../../core/cast.ts";
import {
  providerInputError,
  providerRequestErrorCode,
  providerResponseError,
  readProviderTextBody,
  requiredInputString,
  runProviderRequest,
  ProviderDispatchRequestError,
} from "../provider-runtime.ts";
import { gmailApiBaseUrl, gmailUserUrl, GmailRequestError, readGmailError, sendGmailRequest } from "./api.ts";
import { gmailBatchIdLength, gmailBatchSize } from "./limits.ts";
import { normalizeGmailMessage, summarizeGmailMessage } from "./message.ts";
import { parseMimeHeader } from "./mime.ts";

type Operation = "get" | "trash" | "untrash";

interface BatchItem {
  messageId: string;
  outcome: "succeeded" | "failed" | "unknown";
  status?: number;
  code?: string;
  retryAfterSeconds?: number;
  message?: ReturnType<typeof summarizeGmailMessage>;
}

interface BatchResult {
  total: number;
  succeeded: number;
  failed: number;
  unknown: number;
  results: BatchItem[];
}

// The Gmail discovery document specifies batchPath "batch" relative to rootUrl,
// not the general Google API default /batch/{service}/{version}.
const batchUrl = new URL("/batch", gmailApiBaseUrl).href;
const batchResponseBytes = 4 * 1024 * 1024;

/** Each nested request targets a fixed operation. Never accept arbitrary paths or headers. */
export async function batchMessages(
  input: Record<string, unknown>,
  context: GmailActionContext,
  operation: Operation,
): Promise<BatchResult> {
  const ids = requiredStringArray(input.messageIds, "messageIds", providerInputError);
  if (!ids.length || ids.length > gmailBatchSize)
    throw providerInputError(`Provide 1 to ${gmailBatchSize} message IDs.`);
  const messageIds = ids.map((id) => requiredInputString(id, "messageId"));
  if (new Set(messageIds).size !== ids.length) throw providerInputError("messageIds must be unique.");
  const full = input.detail === "full";
  const boundary = "batch_" + crypto.randomUUID();
  const parts = messageIds.map((id, index) => {
    if (id.length > gmailBatchIdLength || !id.isWellFormed()) throw providerInputError("Invalid Gmail message ID.");
    const url = new URL(gmailUserUrl(context.userId, "messages", id));
    if (operation === "get") {
      url.searchParams.set("format", full ? "full" : "metadata");
      if (!full) for (const name of ["Subject", "From", "To", "Date"]) url.searchParams.append("metadataHeaders", name);
    } else {
      url.pathname += "/" + operation;
      url.searchParams.set("fields", "id");
    }
    const method = operation === "get" ? "GET" : "POST";
    return [
      "--" + boundary,
      "Content-Type: application/http",
      `Content-ID: <item-${index}>`,
      "",
      `${method} ${url.pathname}${url.search} HTTP/1.1`,
      "Accept: application/json",
      "",
      "",
    ].join("\r\n");
  });
  return runProviderRequest({ signal: context.signal, label: "Gmail batch" }, async (signal) => {
    signal.throwIfAborted();
    let results: BatchItem[];
    try {
      const response = await sendGmailRequest(batchUrl, context.accessToken, context.fetcher, {
        method: "POST",
        signal,
        redirect: "manual",
        headers: { "content-type": "multipart/mixed; boundary=" + boundary },
        body: parts.join("\r\n") + `\r\n--${boundary}--\r\n`,
      });
      const body = await readProviderTextBody(response, "Gmail batch", batchResponseBytes, signal);
      const replies = parseReplies(response.headers.get("content-type") ?? "", body, ids.length);
      results = await Promise.all(messageIds.map((id, index) => decodeReply(id, replies.get(index), operation, full)));
    } catch (error) {
      // Propagate caller cancellation. Our own deadline after dispatch, like
      // a lost response, cannot tell us whether Gmail applied the writes.
      context.signal?.throwIfAborted();
      if (
        operation === "get" ||
        error instanceof ProviderDispatchRequestError ||
        (error instanceof GmailRequestError && error.status >= 400 && error.status < 500)
      )
        throw error;
      results = messageIds.map((messageId) => ({ messageId, outcome: "unknown", code: "UnconfirmedBatch" }));
    }
    return {
      total: results.length,
      succeeded: results.filter((item) => item.outcome === "succeeded").length,
      failed: results.filter((item) => item.outcome === "failed").length,
      unknown: results.filter((item) => item.outcome === "unknown").length,
      results,
    };
  });
}

// Gmail echoes each Content-ID with a response- prefix. Never assign a missing,
// duplicated or malformed part to a different message based on its position.
function parseReplies(contentType: string, body: string, count: number): Map<number, string | undefined> {
  const type = parseMimeHeader(contentType);
  const boundary = type.parameters.get("boundary");
  if (
    type.token !== "multipart/mixed" ||
    type.duplicateParameters ||
    !boundary ||
    boundary.length > 70 ||
    /[^\x20-\x7e]/.test(boundary)
  )
    throw providerResponseError("Invalid Gmail batch response boundary.");
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const delimiters = body.matchAll(new RegExp(`^--${escaped}(--)?[ \\t]*(?:\\r?\\n|$)`, "gm"));
  const replies = new Map<number, string | undefined>();
  let start: number | undefined;
  let parts = 0;
  for (const delimiter of delimiters) {
    if (start !== undefined) {
      if (++parts > gmailBatchSize) throw providerResponseError("Too many Gmail batch response parts.");
      const part = body.slice(start, delimiter.index);
      const separator = /\r?\n\r?\n/.exec(part);
      if (separator) {
        const headers = part.slice(0, separator.index);
        const ids = headers.match(/^content-id:[^\r\n]*$/gim) ?? [];
        const match = /^content-id:[ \t]*<response-item-(\d+)>[ \t]*$/i.exec(ids[0] ?? "");
        if (ids.length === 1 && match && Number(match[1]) < count) {
          const index = Number(match[1]);
          const valid = /^content-type:[ \t]*application\/http(?:;[^\r\n]*)?[ \t]*$/im.test(headers);
          replies.set(
            index,
            valid && !replies.has(index) ? part.slice(separator.index + separator[0].length) : undefined,
          );
        }
      }
    }
    if (delimiter[1]) return replies;
    start = delimiter.index + delimiter[0].length;
  }
  throw providerResponseError("Incomplete Gmail batch response.");
}

async function decodeReply(
  messageId: string,
  reply: string | undefined,
  operation: Operation,
  full: boolean,
): Promise<BatchItem> {
  const invalid: BatchItem = { messageId, outcome: "unknown", code: "InvalidBatchResponse" };
  if (!reply) return invalid;
  const statusLine = /^HTTP\/\d(?:\.\d)? (\d{3})(?: [^\r\n]*)?\r?\n/.exec(reply);
  const separator = /\r?\n\r?\n/.exec(reply);
  if (!statusLine || !separator) return invalid;
  const status = Number(statusLine[1]);
  const body = reply.slice(separator.index + separator[0].length);
  if (status >= 400 && status <= 599) {
    const headers = new Headers();
    const retry = /^retry-after:[ \t]*([^\r\n]*)/im.exec(reply.slice(0, separator.index))?.[1];
    if (retry && /^[\x20-\x7e]+$/.test(retry)) headers.set("retry-after", retry);
    const error = await readGmailError(new Response(body, { status, headers }));
    return {
      messageId,
      status,
      outcome: operation !== "get" && status >= 500 ? "unknown" : "failed",
      code: providerRequestErrorCode(error),
      retryAfterSeconds: optionalNumberLike(optionalRecord(error.details)?.retryAfterSeconds),
    };
  }
  if (status !== 200) return invalid;
  try {
    const item = JSON.parse(body) as GmailMessageResource;
    if (item?.id !== messageId) return invalid;
    if (operation !== "get") return { messageId, status, outcome: "succeeded" };
    if (!optionalString(item.threadId)) return invalid;
    const message = summarizeGmailMessage(item);
    if (!full) return { messageId, status, outcome: "succeeded", message };
    // Keep data from raw MIME parts out of the result, including embedded files.
    const { messageText, attachmentList } = normalizeGmailMessage(item);
    const detail = { ...message, messageText, attachmentList };
    return { messageId, status, outcome: "succeeded", message: detail };
  } catch {
    return invalid;
  }
}
