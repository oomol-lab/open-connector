import type { CommunityContext } from "./request.ts";

import { looseArray, optionalNumber, optionalRawString, optionalRecord } from "../../core/cast.ts";
import { createLinkedinError, readLinkedinResponse } from "../linkedin/shared/runtime.ts";
import { downloadUploadSource, withStagedUploadSource } from "../provider-files.ts";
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
async function upload(
  context: CommunityContext,
  target: unknown,
  body: BodyInit,
  signal: AbortSignal | undefined,
  options: {
    bearer?: boolean;
    method?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const headers = new Headers(options.headers);
  if (!(body instanceof FormData)) headers.set("content-type", "application/octet-stream");
  if (options.bearer) headers.set("authorization", `Bearer ${context.accessToken}`);
  const response = await createProviderFetch({ fetch: context.fetcher })(uploadTarget(target), {
    method: options.method ?? "PUT",
    headers,
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" as const } : {}),
    signal,
    redirect: "manual",
  });
  if (!response.ok) throw createLinkedinError(response.status, await readLinkedinResponse(response));
  const etag = response.headers.get("etag");
  await response.body?.cancel();
  return etag?.startsWith('"') && etag.endsWith('"') ? etag.slice(1, -1) : etag;
}
export async function uploadMedia(
  kind: MediaKind,
  input: Record<string, unknown>,
  context: CommunityContext,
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
          signal,
        },
        context,
        async (file) => {
          const owner = requiredInputString(input.ownerUrn, "ownerUrn");
          const captionUrl = optionalRawString(input.captionsUrl);
          const thumbnailUrl = optionalRawString(input.thumbnailUrl);
          const initializeUploadRequest = {
            ...optionalRecord(input.uploadOptions),
            owner,
            ...(kind === "video"
              ? {
                  fileSizeBytes: file.size,
                  uploadCaptions: Boolean(captionUrl),
                  uploadThumbnail: Boolean(thumbnailUrl),
                }
              : {}),
          };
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
            await upload(context, value.uploadUrl, file.body, signal, {
              bearer: true,
              headers: { "content-length": String(file.size) },
            });
          } else {
            const parts = looseArray(value.uploadInstructions).map((part) =>
              requiredResponseRecord(part, "LinkedIn video part"),
            );
            let expected = 0;
            for (const part of parts) {
              const first = optionalNumber(part.firstByte);
              const last = optionalNumber(part.lastByte);
              if (
                !Number.isSafeInteger(first) ||
                !Number.isSafeInteger(last) ||
                first !== expected ||
                last! < first! ||
                first! >= file.size ||
                last! - first! + 1 > 4 * 1024 * 1024
              ) {
                throw new ProviderRequestError(
                  502,
                  "LinkedIn returned invalid video byte ranges",
                  undefined,
                  "provider_error",
                );
              }
              uploadTarget(part.uploadUrl);
              part.lastByte = Math.min(last!, file.size - 1);
              expected = Number(part.lastByte) + 1;
            }
            if (expected !== file.size)
              throw new ProviderRequestError(
                502,
                "LinkedIn video instructions do not cover the file",
                undefined,
                "provider_error",
              );
            const token = optionalRawString(value.uploadToken);
            if (token === undefined)
              throw new ProviderRequestError(
                502,
                "LinkedIn video response is missing uploadToken",
                undefined,
                "provider_error",
              );
            const reader = file.body.getReader();
            const uploadedPartIds: string[] = [];
            let pending: Uint8Array = new Uint8Array(0);
            try {
              for (const part of parts) {
                const length = Number(part.lastByte) - Number(part.firstByte) + 1;
                const bytes = new Uint8Array(length);
                let offset = 0;
                while (offset < length) {
                  if (pending.length === 0) {
                    const chunk = await reader.read();
                    if (chunk.done)
                      throw new ProviderRequestError(
                        502,
                        "Video source ended before its declared size",
                        undefined,
                        "provider_error",
                      );
                    pending = chunk.value;
                  }
                  const count = Math.min(pending.length, length - offset);
                  bytes.set(pending.subarray(0, count), offset);
                  pending = pending.subarray(count);
                  offset += count;
                }
                const etag = await upload(context, part.uploadUrl, bytes, signal);
                if (!etag)
                  throw new ProviderRequestError(
                    502,
                    "LinkedIn video part response is missing ETag",
                    undefined,
                    "provider_error",
                  );
                uploadedPartIds.push(etag);
              }
            } finally {
              await reader.cancel();
              reader.releaseLock();
            }
            if (captionUrl) {
              const captions = await downloadUploadSource({
                url: captionUrl,
                fieldName: "captionsUrl",
                fetcher: context.fetcher,
                signal: signal,
              });
              const form = new FormData();
              form.set(
                "metadata",
                JSON.stringify(
                  optionalRecord(input.captionMetadata) ?? {
                    format: "SRT",
                    source: "USER_PROVIDED",
                    locale: { variant: "AMERICAN", country: "US", language: "EN" },
                    transcriptType: "CLOSED_CAPTION",
                  },
                ),
              );
              form.set("file", new Blob([new Uint8Array(captions.bytes)], { type: "text/plain" }), "captions.srt");
              await upload(context, value.captionsUploadUrl, form, signal, { method: "POST" });
            }
            if (thumbnailUrl) {
              const thumbnail = await downloadUploadSource({
                url: thumbnailUrl,
                fieldName: "thumbnailUrl",
                fetcher: context.fetcher,
                signal: signal,
              });
              await upload(context, value.thumbnailUploadUrl, new Uint8Array(thumbnail.bytes), signal, {
                headers: { "media-type-family": "STILLIMAGE" },
              });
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
  context: CommunityContext,
): Promise<{ mediaUrn: string; status: string; media: Record<string, unknown> }> {
  const mediaUrn = requiredInputString(input.mediaUrn, "mediaUrn");
  const { data } = await request(context, `${kind}s/${encodeURIComponent(mediaUrn)}`);
  const status = optionalRawString(data.status);
  if (!status)
    throw new ProviderRequestError(502, "LinkedIn media response is missing status", undefined, "provider_error");
  return { mediaUrn, status, media: data };
}
