import type { TransitFileUpload } from "../../core/types.ts";
import type { GmailActionContext } from "./api.ts";

import { storeResponseInTransit } from "../../core/request.ts";
import {
  providerInputError,
  providerResponseError,
  ProviderRequestError,
  requiredInputString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { gmailUserUrl, sendGmailRequest } from "./api.ts";
import { decodeGmailRawMessage } from "./attachment-stream.ts";
import { gmailTransferTimeoutMs } from "./limits.ts";

async function readRawMessage(
  messageId: string,
  context: GmailActionContext,
  signal: AbortSignal,
  maxBytes: number,
): Promise<ReadableStream<Uint8Array>> {
  const url = gmailUserUrl(context.userId, "messages", messageId) + "?format=raw&fields=id,raw";
  const response = await sendGmailRequest(url, context.accessToken, context.fetcher, { signal });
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
