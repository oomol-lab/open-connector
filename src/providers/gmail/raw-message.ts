import type { TransitFileUpload } from "../../core/types.ts";
import type { GmailActionContext } from "./api.ts";

import { format as schemaFormat } from "@cfworker/json-schema";
import { optionalRawString, optionalRecord, optionalString, requiredStringArray } from "../../core/cast.ts";
import { readBoundedResponseBytes, storeResponseInTransit } from "../../core/request.ts";
import {
  providerInputError,
  providerResponseError,
  ProviderRequestError,
  parseProviderJsonBodyText,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { gmailUserUrl, sendGmailRequest } from "./api.ts";
import { decodeGmailRawMessage } from "./attachment-stream.ts";
import { gmailMaxAttachmentBytes, gmailTransferTimeoutMs } from "./limits.ts";
import { createForwardMime } from "./mime.ts";

async function readRawMessage(
  messageId: string,
  context: GmailActionContext,
  signal: AbortSignal,
  maxBytes: number,
): Promise<ReadableStream<Uint8Array>> {
  const url = gmailUserUrl(context.userId, "messages", messageId) + "?format=raw&fields=id,raw";
  const response = await sendGmailRequest(url, context.accessToken, context.fetcher, { signal, redirect: "manual" });
  if (!response.body) throw providerResponseError("Gmail raw message response has no body.");
  return decodeGmailRawMessage(response.body, maxBytes, messageId);
}

export async function getRawMessage(
  input: Record<string, unknown>,
  context: GmailActionContext,
): Promise<TransitFileUpload> {
  const { transitFiles } = context;
  if (!transitFiles) throw providerInputError("Gmail raw downloads require transit file storage.");
  const messageId = requiredInputString(input.messageId, "messageId");
  return runProviderRequest(
    { signal: context.signal, label: "Gmail raw message", timeoutMs: gmailTransferTimeoutMs },
    async (signal) => {
      signal.throwIfAborted();
      const body = await readRawMessage(messageId, context, signal, transitFiles.maxBytes);
      return storeResponseInTransit(new Response(body), transitFiles, {
        name: "message.eml",
        mimeType: "message/rfc822",
        fieldName: "Gmail raw message",
        signal,
        createError: (message) => new ProviderRequestError(413, message),
      });
    },
  );
}

interface ForwardResult {
  draftId?: string;
  messageId?: string;
  threadId?: string;
}

function forwardRecipients(value: unknown, field: string): string[] {
  const addresses = requiredStringArray(Array.isArray(value) ? value : [value], field, providerInputError);
  if (!addresses.length || addresses.some((address) => !schemaFormat.email!(address)))
    throw providerInputError(`${field} must contain valid email addresses.`);
  return addresses;
}

/** Use the Gmail media upload URI so the encoded source never needs a second base64 JSON envelope. */
export async function forwardMessage(
  input: Record<string, unknown>,
  context: GmailActionContext,
  operation: "draft" | "send",
): Promise<ForwardResult> {
  const messageId = requiredInputString(input.messageId, "messageId");
  const to = forwardRecipients(input.to, "to");
  const cc = input.cc === undefined ? undefined : forwardRecipients(input.cc, "cc");
  const bcc = input.bcc === undefined ? undefined : forwardRecipients(input.bcc, "bcc");
  return runProviderRequest(
    { signal: context.signal, label: "Gmail forward", timeoutMs: gmailTransferTimeoutMs },
    async (signal) => {
      signal.throwIfAborted();
      const stream = await readRawMessage(messageId, context, signal, gmailMaxAttachmentBytes);
      // Complete validation (including source ID and size) before sending any bytes.
      const source = await readBoundedResponseBytes(new Response(stream), {
        signal,
        maxBytes: gmailMaxAttachmentBytes,
        fieldName: "Forwarded email",
        createError: (message) => new ProviderRequestError(413, message),
      });
      const body = createForwardMime(source, {
        to,
        cc,
        bcc,
        subject: optionalRawString(input.subject),
        body: optionalRawString(input.body),
        isHtml: input.isHtml === true,
      });
      const url = new URL(
        operation === "draft"
          ? gmailUserUrl(context.userId, "drafts")
          : gmailUserUrl(context.userId, "messages", "send"),
      );
      url.pathname = "/upload" + url.pathname;
      url.searchParams.set("uploadType", "media");
      url.searchParams.set("fields", operation === "draft" ? "id,message(id,threadId)" : "id,threadId");
      signal.throwIfAborted();
      const response = await sendGmailRequest(url.href, context.accessToken, context.fetcher, {
        method: "POST",
        signal,
        body,
        redirect: "manual",
        headers: { "content-type": body.type },
      });
      const payload = requiredResponseRecord(
        parseProviderJsonBodyText(await readProviderTextBody(response, "Gmail forward", 64 * 1024, signal), {
          emptyBody: null,
          invalidJsonMessage: "Gmail forward response must be valid JSON",
        }),
        "Gmail forward response",
      );
      const id = requiredResponseString(payload.id, "Gmail forward result ID");
      if (operation === "send") return { messageId: id, threadId: optionalString(payload.threadId) };
      const message = optionalRecord(payload.message);
      return { draftId: id, messageId: optionalString(message?.id), threadId: optionalString(message?.threadId) };
    },
  );
}
