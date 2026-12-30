import type { TransitUploadSource } from "../provider-files.ts";
import type { WeixinBotContext, WeixinRequestOptions } from "./runtime.ts";
import type { Cipheriv, Decipheriv } from "node:crypto";

import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { optionalString } from "../../core/cast.ts";
import { parseContentLength, storeResponseInTransit } from "../../core/request.ts";
import { fetchTransitUpload, transitUploadChunks, withTransitUploadSource } from "../provider-files.ts";
import {
  ProviderRequestError,
  providerFetch,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

type WeixinRequest = (options: WeixinRequestOptions) => Promise<Record<string, unknown>>;
type MediaKind = "image" | "video" | "file";

const cdnBaseUrl = "https://novac2c.cdn.weixin.qq.com/c2c";

export async function sendWeixinMedia(
  input: Record<string, unknown>,
  context: WeixinBotContext,
  request: WeixinRequest,
): Promise<Record<string, unknown>> {
  const toUserId = requiredInputString(input.toUserId, "toUserId");
  const contextToken = requiredInputString(input.contextToken, "contextToken");
  const kind = readMediaKind(input.mediaType);
  const key = randomBytes(16);
  const { name, sizeBytes, encryptedSize, encryptedParam } = await withTransitUploadSource(
    input.file,
    context,
    async (source) => {
      const { sizeBytes } = source;
      const rawfilemd5 = await mediaDigest(source, context.signal);
      // PKCS#7 adds a full block when the plaintext is already block-aligned.
      const encryptedSize = sizeBytes + 16 - (sizeBytes % 16);
      const filekey = randomBytes(16).toString("hex");
      const upload = await request({
        context,
        path: "/ilink/bot/getuploadurl",
        label: "Weixin get upload URL",
        body: {
          filekey,
          media_type: kind === "image" ? 1 : kind === "video" ? 2 : 3,
          to_user_id: toUserId,
          rawsize: sizeBytes,
          rawfilemd5,
          filesize: encryptedSize,
          no_need_thumb: true,
          aeskey: key.toString("hex"),
          base_info: { channel_version: "1.0.0", bot_agent: "OpenConnector/1.0.0" },
        },
      });
      const uploadUrl = resolveCdnUrl(upload.upload_full_url, upload.upload_param, "upload", filekey);
      const encryptedParam = await uploadEncryptedMedia({
        source,
        sourceMd5: rawfilemd5,
        uploadUrl,
        encryptedSize,
        key,
        signal: context.signal,
      });
      return { name: source.name, sizeBytes, encryptedSize, encryptedParam };
    },
  );

  const caption = optionalString(input.caption);
  if (caption) await sendItem(request, context, toUserId, contextToken, { type: 1, text_item: { text: caption } });
  const media = {
    encrypt_query_param: encryptedParam,
    aes_key: Buffer.from(key.toString("hex")).toString("base64"),
    encrypt_type: 1,
  };
  const item =
    kind === "image"
      ? { type: 2, image_item: { media, mid_size: encryptedSize } }
      : kind === "video"
        ? { type: 5, video_item: { media, video_size: encryptedSize } }
        : { type: 4, file_item: { media, file_name: name, len: String(sizeBytes) } };
  const result = await sendItem(request, context, toUserId, contextToken, item);
  return { messageId: optionalString(result.message_id) ?? null };
}

// iLink needs the plaintext digest before it issues the upload URL. Reopen
// the scoped file for encryption rather than buffering it across requests.
async function mediaDigest(source: TransitUploadSource, signal?: AbortSignal): Promise<string> {
  const hash = createHash("md5");
  for await (const chunk of transitUploadChunks(source, signal)) hash.update(chunk);
  return hash.digest("hex");
}

interface MediaUpload {
  source: TransitUploadSource;
  sourceMd5: string;
  uploadUrl: string;
  encryptedSize: number;
  key: Buffer;
  signal?: AbortSignal;
}

async function uploadEncryptedMedia({
  source,
  sourceMd5,
  uploadUrl,
  encryptedSize,
  key,
  signal,
}: MediaUpload): Promise<string> {
  return runProviderRequest({ signal, label: "Weixin CDN upload" }, async (signal) => {
    const response = await fetchTransitUpload(
      providerFetch,
      uploadUrl,
      { method: "POST", headers: { "content-type": "application/octet-stream" }, signal },
      {
        sizeBytes: encryptedSize,
        async openBody() {
          const cipher = createCipheriv("aes-128-ecb", key, null);
          return (await source.openBody()).pipeThrough(mediaCipher(cipher, sourceMd5), { signal });
        },
      },
    );
    void response.body?.cancel().catch(() => undefined);
    const param = response.headers.get("x-encrypted-param");
    if (response.status !== 200 || !param) {
      throw new ProviderRequestError(502, `Weixin CDN upload failed with HTTP ${response.status}`);
    }
    return param;
  });
}

export async function downloadWeixinMedia(
  input: Record<string, unknown>,
  context: WeixinBotContext,
): Promise<Record<string, unknown>> {
  const transitFiles = context.transitFiles;
  if (!transitFiles) throw new ProviderRequestError(400, "Transit file storage is not enabled.");
  const item = requiredResponseRecord(input.item, "Weixin media item");
  const details = readMediaDetails(item);
  const url = resolveCdnUrl(details.fullUrl, details.encryptedParam, "download");
  if (details.key && details.key.length !== 16) throw providerResponseError("Weixin media AES key is invalid");
  return runProviderRequest({ signal: context.signal, label: "Weixin CDN download" }, async (signal) => {
    const response = await providerFetch(url, { signal });
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => undefined);
      throw providerResponseError(`Weixin CDN download failed with HTTP ${response.status}`);
    }
    const maxBytes = transitFiles.maxBytes + (details.key ? 16 : 0);
    if ((parseContentLength(response.headers.get("content-length")) ?? 0) > maxBytes) {
      void response.body.cancel().catch(() => undefined);
      throw new ProviderRequestError(413, "Weixin media is too large");
    }
    const plaintext = details.key
      ? response.body.pipeThrough(mediaCipher(createDecipheriv("aes-128-ecb", details.key, null)), { signal })
      : response.body;
    const [prefix, body] = plaintext.tee();
    const mimeType = detectImageMimeType(await mediaPrefix(prefix)) ?? details.mimeType;
    const name = optionalString(input.name) ?? mediaNameForMimeType(details.name, mimeType);
    const stored = await storeResponseInTransit(new Response(body), transitFiles, {
      name,
      mimeType,
      fieldName: "Weixin media",
      createError: (message) => new ProviderRequestError(413, message),
      signal,
    });
    return { file: { ...stored, name, mimeType } };
  });
}

async function sendItem(
  request: WeixinRequest,
  context: WeixinBotContext,
  toUserId: string,
  contextToken: string,
  item: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return request({
    context,
    path: "/ilink/bot/sendmessage",
    label: "Weixin send media",
    body: {
      msg: {
        from_user_id: "",
        to_user_id: toUserId,
        client_id: randomUUID(),
        message_type: 2,
        message_state: 2,
        context_token: contextToken,
        item_list: [item],
      },
      base_info: { channel_version: "1.0.0", bot_agent: "OpenConnector/1.0.0" },
    },
  });
}

function readMediaKind(value: unknown): MediaKind {
  const kind = requiredInputString(value, "mediaType");
  if (kind === "image" || kind === "video" || kind === "file") return kind;
  throw new ProviderRequestError(400, "mediaType must be image, video, or file");
}

function resolveCdnUrl(
  fullUrl: unknown,
  encryptedParam: unknown,
  operation: "upload" | "download",
  filekey?: string,
): string {
  const direct = optionalString(fullUrl);
  if (direct) return direct;
  const param = optionalString(encryptedParam);
  if (!param) throw providerResponseError(`Weixin CDN ${operation} parameters are missing`);
  const url = new URL(`${cdnBaseUrl}/${operation}`);
  url.searchParams.set("encrypted_query_param", param);
  if (filekey) url.searchParams.set("filekey", filekey);
  return url.toString();
}

function readMediaDetails(item: Record<string, unknown>): {
  encryptedParam: string;
  fullUrl?: string;
  key?: Buffer;
  name: string;
  mimeType: string;
} {
  const type = item.type;
  const field =
    type === 2
      ? "image_item"
      : type === 3
        ? "voice_item"
        : type === 4
          ? "file_item"
          : type === 5
            ? "video_item"
            : undefined;
  if (!field) throw new ProviderRequestError(400, "item must contain image, voice, file, or video media");
  const content = requiredResponseRecord(item[field], field);
  const media = requiredResponseRecord(content.media, `${field}.media`);
  const fileName = optionalString(content.file_name) ?? "weixin-file.bin";
  const keyText = type === 2 ? optionalString(content.aeskey) : undefined;
  const key = keyText ? Buffer.from(keyText, "hex") : parseKey(optionalString(media.aes_key));
  if (type !== 2 && !key) throw providerResponseError(`Weixin ${field} AES key is missing`);
  return {
    encryptedParam: optionalString(media.encrypt_query_param) ?? "",
    fullUrl: optionalString(media.full_url),
    key,
    name:
      type === 4 ? fileName : type === 2 ? "weixin-image.jpg" : type === 3 ? "weixin-voice.silk" : "weixin-video.mp4",
    mimeType: type === 2 ? "image/jpeg" : type === 3 ? "audio/silk" : type === 5 ? "video/mp4" : fileMimeType(fileName),
  };
}

function parseKey(value: string | undefined): Buffer | undefined {
  if (!value) return undefined;
  const decoded = Buffer.from(value, "base64");
  return decoded.length === 32 ? Buffer.from(decoded.toString("ascii"), "hex") : decoded;
}

function mediaCipher(cipher: Cipheriv | Decipheriv, sourceMd5?: string): TransformStream<Uint8Array, Uint8Array> {
  // A replay can change without changing the padded upload length. Verify the
  // digest supplied to iLink before releasing the final ciphertext block.
  const digest = sourceMd5 ? createHash("md5") : undefined;
  return new TransformStream({
    transform(chunk, controller) {
      digest?.update(chunk);
      const bytes = cipher.update(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      if (bytes.length) controller.enqueue(bytes);
    },
    flush(controller) {
      if (digest && digest.digest("hex") !== sourceMd5)
        throw providerResponseError("Weixin media changed during upload");
      const bytes = cipher.final();
      if (bytes.length) controller.enqueue(bytes);
    },
  });
}

/** Read only the image signature, even if the CDN splits it across chunks. */
async function mediaPrefix(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const prefix = Buffer.alloc(12);
  let offset = 0;
  try {
    while (offset < prefix.length) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = value.subarray(0, prefix.length - offset);
      prefix.set(bytes, offset);
      offset += bytes.length;
    }
    return prefix.subarray(0, offset);
  } finally {
    // Cancelling one tee branch settles only after its sibling has drained.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function detectImageMimeType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const prefix = bytes.subarray(0, 12).toString("ascii");
  if (prefix.startsWith("GIF87a") || prefix.startsWith("GIF89a")) return "image/gif";
  if (prefix.startsWith("RIFF") && prefix.endsWith("WEBP")) return "image/webp";
  return undefined;
}

function mediaNameForMimeType(name: string, mimeType: string): string {
  const extension =
    mimeType === "image/png"
      ? ".png"
      : mimeType === "image/gif"
        ? ".gif"
        : mimeType === "image/webp"
          ? ".webp"
          : undefined;
  return extension ? name.replace(/\.[^.]+$/, extension) : name;
}

function fileMimeType(name: string): string {
  const extension = name.toLowerCase().match(/\.[^.]+$/)?.[0];
  const types: Record<string, string> = {
    ".csv": "text/csv",
    ".json": "application/json",
    ".md": "text/markdown",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".zip": "application/zip",
  };
  return (extension && types[extension]) ?? "application/octet-stream";
}
