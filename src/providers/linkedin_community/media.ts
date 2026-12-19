import type { OAuthProviderContext } from "../provider-executors.ts";

import { looseArray, optionalNumber, optionalRawString, optionalRecord } from "../../core/cast.ts";
import { createLinkedinError, readLinkedinResponse } from "../linkedin/shared/runtime.ts";
import { createStreamingMultipartBody, withStagedUploadSource, withUploadSource } from "../provider-files.ts";
import {
  createProviderFetch,
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import { request } from "./request.ts";

export type MediaKind = "image" | "video" | "document";

const limits: Record<MediaKind, number> = {
  image: 20 * 1024 * 1024,
  video: 5 * 1024 * 1024 * 1024,
  document: 100 * 1024 * 1024,
};

interface MediaUploadOptions {
  bearer?: boolean;
  method?: string;
  headers?: Record<string, string>;
}

interface MediaUploadRequestInit extends RequestInit {
  duplex?: "half";
}

interface VideoPart {
  url: string;
  size: number;
}

function uploadTarget(value: unknown): string {
  const raw = optionalRawString(value);
  let target: URL;
  try {
    target = new URL(raw ?? "");
  } catch {
    throw new ProviderRequestError(502, "LinkedIn upload URL is missing or invalid", undefined, "provider_error");
  }
  if (
    target.protocol !== "https:" ||
    target.hostname !== "www.linkedin.com" ||
    target.port ||
    target.username ||
    target.password ||
    !(target.pathname.startsWith("/dms-uploads/") || target.pathname.startsWith("/dms-mpf-uploads/"))
  ) {
    throw new ProviderRequestError(502, "LinkedIn returned an unsupported upload URL", undefined, "provider_error");
  }
  return target.toString();
}

// Validate all ranges before sending any bytes to LinkedIn.
function readVideoParts(value: unknown, size: number): VideoPart[] {
  const parts: VideoPart[] = [];
  let expected = 0;

  for (const item of looseArray(value)) {
    const part = requiredResponseRecord(item, "LinkedIn video part");
    const first = optionalNumber(part.firstByte);
    const last = optionalNumber(part.lastByte);
    if (
      first === undefined ||
      last === undefined ||
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(last) ||
      first !== expected ||
      last < first ||
      first >= size ||
      last - first + 1 > 4 * 1024 * 1024
    ) {
      throw new ProviderRequestError(502, "LinkedIn returned invalid video byte ranges", undefined, "provider_error");
    }

    // The final range may extend past EOF; upload only the remaining bytes.
    const end = Math.min(last, size - 1);
    parts.push({ url: uploadTarget(part.uploadUrl), size: end - first + 1 });
    expected = end + 1;
  }

  if (expected !== size) {
    throw new ProviderRequestError(
      502,
      "LinkedIn video instructions do not cover the file",
      undefined,
      "provider_error",
    );
  }
  return parts;
}

async function uploadVideoParts(
  context: OAuthProviderContext,
  body: ReadableStream<Uint8Array>,
  parts: readonly VideoPart[],
): Promise<string[]> {
  const reader = body.getReader();
  const uploadedPartIds: string[] = [];
  let pending: Uint8Array = new Uint8Array(0);

  try {
    for (const part of parts) {
      const bytes = new Uint8Array(part.size);
      let offset = 0;
      while (offset < part.size) {
        context.signal?.throwIfAborted();
        if (pending.length === 0) {
          const chunk = await reader.read();
          if (chunk.done) {
            throw new ProviderRequestError(
              502,
              "Video source ended before its declared size",
              undefined,
              "provider_error",
            );
          }
          pending = chunk.value;
        }

        const count = Math.min(pending.length, part.size - offset);
        bytes.set(pending.subarray(0, count), offset);
        pending = pending.subarray(count);
        offset += count;
      }

      const etag = await upload(context, part.url, bytes);
      if (!etag) {
        throw new ProviderRequestError(
          502,
          "LinkedIn video part response is missing ETag",
          undefined,
          "provider_error",
        );
      }
      uploadedPartIds.push(etag);
    }
    return uploadedPartIds;
  } finally {
    // Cleanup must not replace an upstream result or failure.
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function upload(
  context: OAuthProviderContext,
  target: unknown,
  body: BodyInit,
  options: MediaUploadOptions = {},
) {
  const headers = new Headers(options.headers);
  if (!(body instanceof FormData) && !headers.has("content-type"))
    headers.set("content-type", "application/octet-stream");
  if (options.bearer) headers.set("authorization", `Bearer ${context.accessToken}`);

  const init: MediaUploadRequestInit = {
    method: options.method ?? "PUT",
    headers,
    body,
    duplex: body instanceof ReadableStream ? "half" : undefined,
    signal: context.signal,
    redirect: "manual",
  };
  const response = await createProviderFetch({ fetch: context.fetcher })(uploadTarget(target), init);
  if (!response.ok) throw createLinkedinError(response.status, await readLinkedinResponse(response));

  const etag = response.headers.get("etag");
  await response.body?.cancel();
  return etag?.startsWith('"') && etag.endsWith('"') ? etag.slice(1, -1) : etag;
}

export async function uploadMedia(
  kind: MediaKind,
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<{ mediaUrn: string; uploaded: boolean }> {
  return runProviderRequest(
    { label: "LinkedIn media upload", timeoutMs: 600000, signal: context.signal },
    async (signal) => {
      const uploadContext = { ...context, signal };
      return withStagedUploadSource(
        {
          url: requiredInputString(input.fileUrl, "fileUrl"),
          fieldName: "fileUrl",
          maximumBytes: limits[kind],
        },
        uploadContext,
        async (file) => {
          const owner = requiredInputString(input.ownerUrn, "ownerUrn");
          const captionUrl = optionalRawString(input.captionsUrl);
          const thumbnailUrl = optionalRawString(input.thumbnailUrl);
          const initializeUploadRequest: Record<string, unknown> = {
            ...optionalRecord(input.uploadOptions),
            owner,
          };
          if (kind === "video") {
            initializeUploadRequest.fileSizeBytes = file.size;
            initializeUploadRequest.uploadCaptions = Boolean(captionUrl);
            initializeUploadRequest.uploadThumbnail = Boolean(thumbnailUrl);
          }

          const { data } = await request(uploadContext, `${kind}s`, {
            method: "POST",
            query: { action: "initializeUpload" },
            body: { initializeUploadRequest },
          });
          const value = requiredResponseRecord(data.value, "LinkedIn upload response");
          const mediaUrn = optionalRawString(value[kind]);
          if (!mediaUrn?.startsWith(`urn:li:${kind}:`))
            throw new ProviderRequestError(
              502,
              "LinkedIn upload response is missing media URN",
              undefined,
              "provider_error",
            );

          if (kind !== "video") {
            await upload(uploadContext, value.uploadUrl, file.body, {
              bearer: true,
              headers: { "content-length": String(file.size) },
            });
          } else {
            const parts = readVideoParts(value.uploadInstructions, file.size);
            const token = optionalRawString(value.uploadToken);
            if (token === undefined)
              throw new ProviderRequestError(
                502,
                "LinkedIn video response is missing uploadToken",
                undefined,
                "provider_error",
              );
            const uploadedPartIds = await uploadVideoParts(uploadContext, file.body, parts);

            if (captionUrl) {
              const metadata = JSON.stringify(
                optionalRecord(input.captionMetadata) ?? {
                  format: "SRT",
                  source: "USER_PROVIDED",
                  locale: { variant: "AMERICAN", country: "US", language: "EN" },
                  transcriptType: "CLOSED_CAPTION",
                },
              );
              await withUploadSource({ url: captionUrl, fieldName: "captionsUrl" }, uploadContext, async (captions) => {
                const multipart = createStreamingMultipartBody(
                  {
                    name: "file",
                    fileName: "captions.srt",
                    contentType: "text/plain",
                    body: captions.body,
                    openBody: captions.openBody,
                    size: captions.size,
                  },
                  [{ name: "metadata", value: metadata }],
                );
                await upload(uploadContext, value.captionsUploadUrl, await multipart.openBody(), {
                  method: "POST",
                  headers: {
                    "content-type": multipart.contentType,
                    "content-length": String(multipart.contentLength),
                  },
                });
              });
            }

            if (thumbnailUrl) {
              await withUploadSource(
                {
                  url: thumbnailUrl,
                  fieldName: "thumbnailUrl",
                },
                uploadContext,
                (thumbnail) =>
                  upload(uploadContext, value.thumbnailUploadUrl, thumbnail.body, {
                    headers: { "media-type-family": "STILLIMAGE", "content-length": String(thumbnail.size) },
                  }),
              );
            }

            await request(uploadContext, "videos", {
              method: "POST",
              query: { action: "finalizeUpload" },
              body: {
                finalizeUploadRequest: { video: mediaUrn, uploadToken: token, uploadedPartIds },
              },
            });
          }

          return { mediaUrn, uploaded: true };
        },
      );
    },
  );
}

export async function getMedia(
  kind: MediaKind,
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<{ mediaUrn: string; status: string; media: Record<string, unknown> }> {
  const mediaUrn = requiredInputString(input.mediaUrn, "mediaUrn");
  const { data } = await request(context, `${kind}s/${encodeURIComponent(mediaUrn)}`);
  const status = optionalRawString(data.status);
  if (!status)
    throw new ProviderRequestError(502, "LinkedIn media response is missing status", undefined, "provider_error");
  return { mediaUrn, status, media: data };
}
