import type { OAuthProviderContext } from "../provider-executors.ts";
import type { AttachmentSource } from "./attachment-upload.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import {
  ProviderDispatchRequestError,
  ProviderRequestError,
  isAbortLikeError,
  providerFetch,
  providerResponseError,
  readProviderTextBody,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import { microsoftGraphJson } from "./microsoft-graph.ts";

const maxSize = 150 * 1024 * 1024;
const partSize = 2 * 1024 * 1024;
const uploadTimeoutMs = 5 * 60 * 1000;

// Graph's session URL is a pre-authenticated Outlook URL. Never send the Graph
// bearer token to it, follow redirects or return its query string to callers.
function uploadEndpoint(value: unknown): string {
  const url = optionalString(value);
  const parsed = url ? URL.parse(url) : null;
  if (
    !url ||
    !parsed ||
    parsed.origin !== "https://outlook.office.com" ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  ) {
    throw providerResponseError("Invalid Outlook upload session URL.");
  }
  return url;
}

function checkNextOffset(session: unknown, offset: number): void {
  const ranges = optionalRecord(session)?.nextExpectedRanges;
  if (!Array.isArray(ranges) || ranges.length !== 1 || (ranges[0] !== String(offset) && ranges[0] !== offset + "-")) {
    throw providerResponseError("Unexpected Outlook upload offset.");
  }
}

function completedAttachmentId(response: Response): string {
  const location = response.headers.get("location");
  const url = location ? URL.parse(location) : null;
  const match = url && /\/attachments(?:\('([^']+)'\)|\/([^/]+))\/?$/i.exec(url.pathname);
  const id = match?.[1] ?? match?.[2];
  if (id) {
    try {
      return decodeURIComponent(id);
    } catch {
      /* Never include the location in an error. */
    }
  }
  throw providerResponseError(
    "Outlook completed the upload without a valid attachment ID. Check list_attachments before retrying.",
  );
}

async function putPart(
  url: string,
  part: Uint8Array<ArrayBuffer>,
  offset: number,
  total: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  const end = offset + part.length;
  return runProviderRequest({ label: "Outlook attachment part", signal }, async (signal) => {
    let response: Response;
    try {
      response = await providerFetch(url, {
        method: "PUT",
        redirect: "manual",
        signal,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(part.length),
          "content-range": `bytes ${offset}-${end - 1}/${total}`,
        },
        body: part,
      });
    } catch (error) {
      if (error instanceof ProviderDispatchRequestError || signal.aborted || isAbortLikeError(error)) throw error;
      throw providerResponseError("Outlook attachment transfer failed.");
    }
    if (response.status === 200 && end < total) {
      let session: unknown;
      try {
        session = JSON.parse(await readProviderTextBody(response, "Outlook upload progress", 64 * 1024, signal));
      } catch (error) {
        if (signal.aborted || isAbortLikeError(error)) throw error;
        throw providerResponseError("Invalid Outlook upload progress.");
      }
      checkNextOffset(session, end);
      return;
    }
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 201 && end === total) return completedAttachmentId(response);
    throw new ProviderRequestError(
      response.status >= 400 ? response.status : 502,
      `Unexpected Outlook attachment upload status: ${response.status}.`,
      withRetryAfterSeconds(response),
    );
  });
}

/** Read one part at a time, withholding the final PUT until the recorded size matches EOF. */
export async function uploadLargeAttachment(
  path: string,
  source: AttachmentSource,
  context: OAuthProviderContext,
): Promise<string> {
  return runProviderRequest(
    { label: "Outlook attachment upload", signal: context.signal, timeoutMs: uploadTimeoutMs },
    async (signal) => {
      const reader = source.body.getReader();
      const cancel = () => void reader.cancel().catch(() => undefined);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        signal.throwIfAborted();
        const total = source.sizeBytes;
        if (total > maxSize) throw new ProviderRequestError(413, "Outlook attachment exceeds 150 MiB.");
        const session = await microsoftGraphJson<{ uploadUrl?: unknown }>(path + "/createUploadSession", {
          ...context,
          signal,
          label: "Outlook create upload session",
          body: {
            AttachmentItem: { attachmentType: "file", name: source.name, size: total, contentType: source.contentType },
          },
        });
        const url = uploadEndpoint(session?.uploadUrl);
        checkNextOffset(session, 0);
        let offset = 0;
        let part = new Uint8Array(partSize);
        let filled = 0;
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          if (offset + filled + value.byteLength > total)
            throw providerResponseError("Outlook upload exceeds the recorded file size.");
          let index = 0;
          while (index < value.byteLength) {
            const count = Math.min(part.length - filled, value.byteLength - index);
            part.set(value.subarray(index, index + count), filled);
            filled += count;
            index += count;
            if (filled === part.length && offset + filled < total) {
              await putPart(url, part, offset, total, signal);
              offset += filled;
              part = new Uint8Array(Math.min(partSize, total - offset));
              filled = 0;
            }
          }
        }
        if (offset + filled !== total)
          throw providerResponseError("Outlook upload ended before the recorded file size.");
        const id = await putPart(url, part, offset, total, signal);
        if (!id) throw providerResponseError("Outlook did not complete the attachment upload.");
        return id;
      } finally {
        signal.removeEventListener("abort", cancel);
        cancel();
        reader.releaseLock();
      }
    },
  );
}
