import type { OAuthProviderContext } from "../provider-executors.ts";

import {
  compactObject,
  optionalRecord,
  optionalString,
  optionalStringArray,
  requiredStringArray,
} from "../../core/cast.ts";
import { encodeNonDotPathSegment, providerInputError, requiredInputString } from "../provider-runtime.ts";
import { microsoftGraphBatch } from "./microsoft-graph-batch.ts";

const summaryFields = [
  "subject",
  "from",
  "receivedDateTime",
  "parentFolderId",
  "isRead",
  "hasAttachments",
  "categories",
  "flag",
];

export function messageHeaders(input: Record<string, unknown>): Record<string, string> | undefined {
  const preferences = [];
  if (input.bodyContentType === "text" || input.bodyContentType === "html") {
    preferences.push(`outlook.body-content-type="${input.bodyContentType}"`);
  }
  if (input.immutableId === true) preferences.push('IdType="ImmutableId"');
  return preferences.length ? { Prefer: preferences.join(", ") } : undefined;
}

export function messagePatch(input: Record<string, unknown>): Record<string, unknown> {
  const patch = compactObject({
    isRead: input.isRead,
    categories: input.categories,
    flag: input.flag,
    inferenceClassification: input.inferenceClassification,
  });
  if (!Object.keys(patch).length) throw providerInputError("Provide at least one message property to update.");
  return patch;
}

export async function batchMessages(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  destinationId?: string,
): Promise<unknown> {
  const ids = requiredStringArray(input.messageIds, "messageIds", providerInputError).map((id) =>
    requiredInputString(id, "messageIds"),
  );
  if (new Set(ids).size !== ids.length) throw providerInputError("messageIds must be distinct.");

  const body = method === "POST" ? { destinationId } : method === "PATCH" ? messagePatch(input) : undefined;
  const fields = new Set(["id", ...(optionalStringArray(input.select) ?? summaryFields)]);
  const query = new URLSearchParams({ $select: [...fields].join(",") });
  const suffix = method === "POST" ? "/move" : method === "GET" ? "?" + query : "";
  const headers = messageHeaders(input);
  const operations = ids.map((id) => ({
    method,
    url: "/me/messages/" + encodeNonDotPathSegment(id) + suffix,
    headers,
    body,
  }));
  const results = await microsoftGraphBatch(context, operations, ({ status, body, code, retryAfterSeconds }, index) => {
    const messageId = ids[index]!;
    const message = optionalRecord(body);
    const newMessageId = optionalString(message?.id);
    if (
      (method === "GET" && status === 200 && newMessageId) ||
      (method === "POST" && status === 201 && newMessageId) ||
      (method === "PATCH" && status === 200) ||
      (method === "DELETE" && status === 204)
    ) {
      return compactObject({
        messageId,
        status,
        outcome: "succeeded",
        newMessageId:
          method === "POST" || (method === "PATCH" && input.immutableId === true) ? newMessageId : undefined,
        message: method === "GET" ? message : undefined,
      });
    }
    // A lost or malformed reply cannot confirm whether a mutation was applied.
    const failed =
      code === "NotAttempted" ||
      (status !== undefined && status >= 400 && status !== 408 && (method === "GET" || status < 500));
    return compactObject({
      messageId,
      status,
      outcome: failed ? "failed" : "unknown",
      code: code ?? (failed ? undefined : "UnknownBatchResult"),
      retryAfterSeconds,
    });
  });
  return {
    total: results.length,
    succeeded: results.filter((item) => item.outcome === "succeeded").length,
    failed: results.filter((item) => item.outcome === "failed").length,
    unknown: results.filter((item) => item.outcome === "unknown").length,
    results,
  };
}
