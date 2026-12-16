import type { WeKnoraContext } from "./runtime.ts";

import {
  compactObject,
  looseArray,
  objectArray,
  optionalBoolean,
  optionalRawString,
  optionalRecord,
  optionalString,
} from "../../core/cast.ts";
import {
  parseProviderJsonBodyText,
  providerResponseError,
  readProviderTextBody,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import { buildWeKnoraHeaders, buildWeKnoraUrl, readWeKnoraError } from "./runtime.ts";

const chatRequestTimeoutMs = 120_000;

function parseSseEvents(text: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  const blocks = text.split(/\r?\n\r?\n/u);
  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/u)) {
      if (line.startsWith("data:")) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const rawData = dataLines.join("\n").trim();
    if (!rawData || rawData === "[DONE]") {
      continue;
    }
    const parsed = parseProviderJsonBodyText(rawData, {
      emptyBody: null,
      invalidJsonMessage: "WeKnora chat stream contained invalid JSON",
    });
    const record = optionalRecord(parsed);
    if (record) {
      events.push(record);
    }
  }
  return events;
}

export async function requestWeKnoraChatStream(
  context: WeKnoraContext,
  path: string,
  sessionId: string,
  body: Record<string, unknown>,
  resourceUrls: string | undefined,
): Promise<Record<string, unknown>> {
  const url = buildWeKnoraUrl(context.apiBaseUrl, path, { resource_urls: resourceUrls });

  return runProviderRequest(
    { signal: context.signal, label: "WeKnora", timeoutMs: chatRequestTimeoutMs },
    async (signal) => {
      const response = await context.fetcher(url, {
        method: "POST",
        headers: await buildWeKnoraHeaders(context, "text/event-stream, application/json", true),
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        throw await readWeKnoraError(response, "execute", signal);
      }
      const text = await readProviderTextBody(response, "WeKnora chat stream", undefined, signal);
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        const payload = requiredResponseRecord(
          parseProviderJsonBodyText(text, {
            emptyBody: null,
            invalidJsonMessage: "WeKnora returned invalid JSON",
          }),
          "WeKnora chat response",
        );
        const data = optionalRecord(payload.data) ?? payload;
        return compactObject({
          sessionId: optionalString(data.session_id) ?? sessionId,
          assistantMessageId: optionalString(data.assistant_message_id),
          answer: optionalRawString(data.answer) ?? optionalRawString(data.content) ?? "",
          thinking: optionalRawString(data.thinking),
          references: objectArray(
            looseArray(data.knowledge_references ?? data.references),
            "references",
            providerResponseError,
          ),
          usage: optionalRecord(data.usage),
          finishReason: optionalString(data.finish_reason),
          truncated: optionalBoolean(data.truncated),
        });
      }

      if (!contentType.includes("text/event-stream")) {
        throw providerResponseError("WeKnora returned an unsupported chat response type.");
      }
      const events = parseSseEvents(text);
      let resolvedSessionId = sessionId;
      let assistantMessageId: string | undefined;
      const answerParts: string[] = [];
      const thinkingParts: string[] = [];
      let references: Array<Record<string, unknown>> = [];
      let usage: Record<string, unknown> | undefined;
      let finishReason: string | undefined;
      let truncated = false;
      let complete = false;
      let finalContent: string | undefined;

      for (const event of events) {
        const responseType = optionalString(event.response_type);
        if (!responseType || responseType === "heartbeat") {
          continue;
        }
        const eventData = optionalRecord(event.data);
        const eventSessionId = optionalString(event.session_id);
        if (eventSessionId) {
          resolvedSessionId = eventSessionId;
        }
        const eventMessageId =
          optionalString(event.assistant_message_id) ?? optionalString(eventData?.assistant_message_id);
        if (eventMessageId) {
          assistantMessageId = eventMessageId;
        }
        if (responseType === "error") {
          const message =
            optionalString(event.content) ??
            optionalString(eventData?.error) ??
            optionalString(eventData?.message) ??
            "WeKnora chat stream returned an error";
          throw providerResponseError(message);
        }
        if (responseType === "stop") {
          throw providerResponseError("WeKnora generation stopped before completing the answer.");
        }
        if (responseType === "answer") {
          const chunk = optionalRawString(event.content);
          if (chunk) {
            answerParts.push(chunk);
          }
          if (optionalBoolean(eventData?.truncated) === true) {
            truncated = true;
          }
        } else if (responseType === "thinking") {
          const chunk = optionalRawString(event.content);
          if (chunk) {
            thinkingParts.push(chunk);
          }
        } else if (responseType === "references") {
          const refs = event.knowledge_references ?? eventData?.knowledge_references;
          if (Array.isArray(refs)) {
            references = objectArray(refs, "WeKnora references", providerResponseError);
          }
        } else if (responseType === "complete") {
          complete = true;
          // Agent completion contains the persisted answer after preamble retractions and replacements.
          finalContent = optionalRawString(eventData?.final_content);
          usage =
            optionalRecord(event.usage) ??
            optionalRecord(eventData?.usage) ??
            optionalRecord(eventData?.turn_usage) ??
            usage;
          finishReason = optionalString(event.finish_reason) ?? finishReason;
        }
      }

      if (!complete) {
        throw providerResponseError("WeKnora chat stream ended before completing the answer.");
      }
      return compactObject({
        sessionId: resolvedSessionId,
        assistantMessageId,
        answer: finalContent ?? answerParts.join(""),
        thinking: thinkingParts.length > 0 ? thinkingParts.join("") : undefined,
        references,
        usage,
        finishReason,
        truncated: truncated ? true : undefined,
      });
    },
  );
}
