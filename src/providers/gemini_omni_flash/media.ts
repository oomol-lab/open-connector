import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { Buffer } from "node:buffer";
import { optionalString, optionalRecord } from "../../core/cast.ts";
import { storeResponseInTransit } from "../../core/request.ts";
import { downloadUploadSource } from "../provider-files.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  requiredResponseString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import { maximumBufferedMediaBytes, readOmniResponse } from "./response.ts";
const googleOrigin = "https://generativelanguage.googleapis.com";
const maximumMediaBytes = 100 * 1024 * 1024;

function googleFileUrl(value: string) {
  const url = new URL(value);
  if (url.origin !== googleOrigin || url.username || url.password)
    throw providerResponseError("Unexpected Google file URL");
  return url;
}

export async function prepareOmniMedia(
  content: Array<Record<string, unknown>>,
  context: ApiKeyProviderContext,
): Promise<Array<Record<string, unknown>>> {
  const { apiKey, fetcher } = context;
  // Reserve time for generation submission and the HTTP response across all input files.
  return runProviderRequest(
    { label: "Gemini Omni media preparation", timeoutMs: 120_000, signal: context.signal },
    async (signal) => {
      const prepared: Array<Record<string, unknown>> = [];
      for (const part of content) {
        signal?.throwIfAborted();
        if (part.type === "text") {
          prepared.push(part);
          continue;
        }
        const source = await downloadUploadSource({
          url: requiredResponseString(part.uri, "media.uri"),
          fetcher,
          fieldName: "mediaUrl",
          maximumBytes: maximumBufferedMediaBytes,
          timeoutMs: 60_000,
          signal,
        });
        const mimeType = source.contentType?.split(";")[0];
        if (!mimeType?.startsWith(`${part.type}/`))
          throw providerInputError(`Media URL must return an ${part.type} MIME type`);
        const headers = { "x-goog-api-key": apiKey };
        const start = await fetcher(`${googleOrigin}/upload/v1beta/files`, {
          method: "POST",
          signal,
          headers: {
            ...headers,
            "content-type": "application/json",
            "x-goog-upload-protocol": "resumable",
            "x-goog-upload-command": "start",
            "x-goog-upload-header-content-length": String(source.bytes.length),
            "x-goog-upload-header-content-type": mimeType,
          },
          body: JSON.stringify({ file: { display_name: "Omni input" } }),
        });
        if (!start.ok) await readOmniResponse(start);
        const uploadUrl = googleFileUrl(requiredResponseString(start.headers.get("x-goog-upload-url"), "upload URL"));
        const uploaded = await readOmniResponse(
          await fetcher(uploadUrl, {
            method: "POST",
            signal,
            headers: {
              ...headers,
              "x-goog-upload-offset": "0",
              "x-goog-upload-command": "upload, finalize",
            },
            body: source.bytes as BodyInit,
          }),
        );
        let file = requiredResponseRecord(uploaded.file, "uploaded file");
        const name = requiredResponseString(file.name, "file.name");
        if (!name.startsWith("files/") || name.split("/").length !== 2)
          throw providerResponseError("Invalid Google file name");
        for (let attempt = 0; file.state === "PROCESSING" && attempt < 60; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          signal?.throwIfAborted();
          file = await readOmniResponse(
            await fetcher(`${googleOrigin}/v1beta/files/${encodeURIComponent(name.slice(6))}`, {
              headers,
              signal,
            }),
          );
        }
        if (file.state !== "ACTIVE")
          throw new ProviderRequestError(
            file.state === "PROCESSING" ? 504 : 502,
            `Google input file is not ready: ${file.state}`,
          );
        prepared.push({
          type: part.type,
          uri: requiredResponseString(file.uri, "file.uri"),
          mime_type: mimeType,
        });
      }
      return prepared;
    },
  );
}

export async function deliverOmniVideo(
  video: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<{ videoUrl: string; contentType: string; fileSize: number } | undefined> {
  const { apiKey, fetcher } = context;
  return runProviderRequest(
    { label: "Gemini Omni video download", timeoutMs: 120_000, signal: context.signal },
    async (signal) => {
      const store = context.transitFiles!;
      const contentType = optionalString(video.mime_type) ?? "video/mp4";
      const maxBytes = Math.min(store.maxBytes, maximumMediaBytes);
      let response: Response;
      const data = optionalString(video.data);
      if (data) {
        const inlineLimit = Math.min(maxBytes, maximumBufferedMediaBytes);
        if (data.length > Math.ceil(inlineLimit / 3) * 4)
          throw providerResponseError(`Google inline video exceeds ${inlineLimit} bytes`);
        const bytes = Buffer.from(data, "base64");
        if (bytes.length > inlineLimit) throw providerResponseError(`Google inline video exceeds ${inlineLimit} bytes`);
        if (!bytes.length) throw providerResponseError("Google returned an empty video");
        response = new Response(bytes);
      } else {
        const url = googleFileUrl(requiredResponseString(video.uri, "video.uri"));
        const filePart = url.pathname.split("/files/")[1]?.split(":")[0];
        if (!filePart || filePart.includes("/")) throw providerResponseError("Invalid Google video file URI");
        const headers = { "x-goog-api-key": apiKey };
        const file = await readOmniResponse(
          await fetcher(`${googleOrigin}/v1beta/files/${encodeURIComponent(filePart)}`, {
            headers,
            signal,
          }),
        );
        if (file.state === "PROCESSING") return undefined;
        if (file.state !== "ACTIVE")
          throw providerResponseError(
            optionalString(optionalRecord(file.error)?.message) ?? "Google video file is unavailable",
          );
        url.pathname = `/v1beta/files/${filePart}:download`;
        url.search = "alt=media";
        response = await fetcher(url, { headers, signal });
        if (!response.ok) await readOmniResponse(response);
      }
      // Streaming stores retain the full provider budget; buffered stores need headroom
      // for the body reader, File construction, and concurrent runtime allocations.
      const stored = await storeResponseInTransit(response, store, {
        maxBytes: store.createFromStream ? maxBytes : Math.min(maxBytes, maximumBufferedMediaBytes),
        name: "omni-video.mp4",
        mimeType: contentType,
        fieldName: "Google video",
        createError: providerResponseError,
        signal,
      });
      if (!stored.sizeBytes) {
        await store.delete(stored.fileId);
        throw providerResponseError("Google returned an empty video");
      }
      return { videoUrl: stored.downloadUrl, contentType, fileSize: stored.sizeBytes };
    },
  );
}
