import type { OAuthProviderContext } from "../provider-executors.ts";

import { Buffer } from "node:buffer";
import { objectArray, optionalString, requiredRecord } from "../../core/cast.ts";
import { readBoundedResponseBytes } from "../../core/request.ts";
import { readTransitFileInput } from "../provider-files.ts";
import {
  ProviderRequestError,
  encodeNonDotPathSegment,
  providerInputError,
  providerResponseError,
  requiredInputString,
  requiredResponseString,
} from "../provider-runtime.ts";
import { microsoftGraphJson, microsoftGraphRequest } from "./microsoft-graph.ts";
import { uploadLargeAttachment } from "./upload-session.ts";

const directLimit = 3 * 1024 * 1024;

export interface AttachmentSource {
  name: string;
  contentType: string;
  sizeBytes: number;
  body: ReadableStream<Uint8Array>;
}

/** Open a scoped transit stream before choosing an upload protocol. */
async function openAttachment(file: unknown, context: OAuthProviderContext): Promise<AttachmentSource> {
  const store = context.transitFiles;
  if (!store?.response) {
    const source = await readTransitFileInput(file, context);
    return {
      name: source.name,
      contentType: source.mimeType || "application/octet-stream",
      sizeBytes: source.file.size,
      body: source.file.stream(),
    };
  }
  const ref = requiredRecord(file, "file", providerInputError);
  const fileId = requiredInputString(ref.fileId, "file.fileId");
  const { ok, body, headers } = await store.response(fileId);
  try {
    const length = headers.get("content-length") ?? "";
    if (!ok || !body || !/^\d+$/.test(length) || !Number.isSafeInteger(Number(length))) {
      throw providerResponseError("Invalid Outlook transit file response.");
    }
    const disposition = headers.get("content-disposition") ?? "";
    const encoded = /;\s*filename\*=UTF-8''([^;]+)$/i.exec(disposition)?.[1];
    const name =
      optionalString(ref.name) ??
      (encoded ? decodeURIComponent(encoded) : /;\s*filename="([^"]*)"/i.exec(disposition)?.[1]) ??
      "attachment";
    const contentType = optionalString(ref.mimeType) ?? headers.get("content-type") ?? "application/octet-stream";
    return { name, contentType, sizeBytes: Number(length), body };
  } catch (error) {
    void body?.cancel().catch(() => undefined);
    throw error;
  }
}

async function fileAttachment(source: AttachmentSource, remaining: number, signal?: AbortSignal) {
  if (source.sizeBytes >= remaining) {
    void source.body.cancel().catch(() => undefined);
    throw new ProviderRequestError(
      413,
      "Outlook direct attachments must total less than 3 MiB. Use a draft and add_attachment for larger files.",
    );
  }
  const bytes = await readBoundedResponseBytes(new Response(source.body), {
    maxBytes: source.sizeBytes,
    signal,
    fieldName: "Outlook attachment",
    createError: providerResponseError,
  });
  if (bytes.byteLength !== source.sizeBytes)
    throw providerResponseError("Outlook attachment size changed during upload.");
  return {
    "@odata.type": "#microsoft.graph.fileAttachment",
    "name": source.name,
    "contentType": source.contentType,
    "contentBytes": Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
  };
}

/** Include the sendMail envelope in the connector's conservative JSON request budget. */
function checkRequestSize(body: unknown): void {
  if (Buffer.byteLength(JSON.stringify(body)) > 4 * 1024 * 1024) {
    throw new ProviderRequestError(
      413,
      "Encoded Outlook attachment request exceeds 4 MiB. Reduce the direct payload size or split multiple files across requests.",
    );
  }
}

export async function withMessageAttachments(
  message: Record<string, unknown>,
  files: unknown,
  context: OAuthProviderContext,
): Promise<Record<string, unknown>> {
  if (files === undefined) return message;
  let remaining = directLimit;
  const attachments = [];
  for (const file of objectArray(files, "attachments", providerInputError)) {
    context.signal?.throwIfAborted();
    const source = await openAttachment(file, context);
    attachments.push(await fileAttachment(source, remaining, context.signal));
    remaining -= source.sizeBytes;
  }
  const result = { ...message, attachments };
  checkRequestSize({ message: result, saveToSentItems: false });
  return result;
}

interface AddedAttachment {
  messageId: string;
  attachmentId: string;
  name: string;
  sizeBytes: number;
}

export async function addAttachment(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<AddedAttachment> {
  const messageId = requiredInputString(input.messageId, "messageId");
  const path = `me/messages/${encodeNonDotPathSegment(messageId)}/attachments`;
  context.signal?.throwIfAborted();
  const source = await openAttachment(input.file, context);
  if (source.sizeBytes >= directLimit) {
    const attachmentId = await uploadLargeAttachment(path, source, context);
    return { messageId, attachmentId, name: source.name, sizeBytes: source.sizeBytes };
  }
  const body = await fileAttachment(source, directLimit, context.signal);
  checkRequestSize(body);
  const result = await microsoftGraphJson<{ id?: unknown }>(path, {
    ...context,
    label: "Outlook add attachment",
    body,
  });
  const attachmentId = requiredResponseString(result?.id, "Outlook attachment ID");
  return { messageId, attachmentId, name: source.name, sizeBytes: source.sizeBytes };
}

export async function deleteAttachment(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<{ success: boolean }> {
  const id = encodeNonDotPathSegment(requiredInputString(input.messageId, "messageId"));
  const attachmentId = encodeNonDotPathSegment(requiredInputString(input.attachmentId, "attachmentId"));
  await microsoftGraphRequest(`me/messages/${id}/attachments/${attachmentId}`, {
    ...context,
    label: "Outlook delete attachment",
    method: "DELETE",
  });
  return { success: true };
}
