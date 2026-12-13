import type { ProviderFetch } from "../provider-runtime.ts";
import type { MediaType, WAMessage } from "@whiskeysockets/baileys";

import { getMediaKeys, getUrlFromDirectPath, normalizeMessageContent, proto } from "@whiskeysockets/baileys";
import { createDecipheriv, createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, stat, statfs, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { ProviderRequestError } from "../provider-runtime.ts";

export interface RecoveredMedia {
  path: string;
  sha256: string;
  sizeBytes: number;
  name: string;
  mimeType: string;
}

interface DownloadOptions {
  message: WAMessage;
  directory: string;
  fetcher: ProviderFetch;
  signal: AbortSignal;
}

export class MediaUnavailableError extends ProviderRequestError {
  constructor(message: string) {
    super(404, message);
  }
}

function mediaContent(message: WAMessage) {
  const content = normalizeMessageContent(message.message);
  const entries: Array<
    [
      MediaType,
      (
        | proto.Message.IImageMessage
        | proto.Message.IVideoMessage
        | proto.Message.IAudioMessage
        | proto.Message.IDocumentMessage
        | proto.Message.IStickerMessage
        | null
        | undefined
      ),
    ]
  > = [
    ["image", content?.imageMessage],
    ["video", content?.videoMessage ?? content?.ptvMessage],
    ["audio", content?.audioMessage],
    ["document", content?.documentMessage],
    ["sticker", content?.stickerMessage],
  ];
  const entry = entries.find(([, media]) => media);
  if (!entry?.[1]) throw new MediaUnavailableError("The original message has no supported media payload.");
  return { type: entry[0], media: entry[1], fileName: content?.documentMessage?.fileName };
}

async function checkSpace(directory: string, bytes = 0): Promise<void> {
  const space = await statfs(directory);
  if (space.bavail * space.bsize < bytes + 2 * 1024 ** 3)
    throw new ProviderRequestError(507, "Storage reserve reached; WhatsApp media remains retryable.");
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Stream through guarded HTTP and Node's AES implementation, using Baileys key derivation.
 * Baileys' combined downloader uses unguarded global fetch and does not verify source hashes.
 * Both source hashes are verified before a file can enter the persistent archive.
 */
export async function recoverMedia(options: DownloadOptions): Promise<RecoveredMedia> {
  const message = options.message;
  const originalHash = mediaContent(message).media.fileSha256;
  if (!originalHash || originalHash.length !== 32)
    throw new MediaUnavailableError("The source message lacks a media checksum; original details must be recovered.");
  const sha256 = Buffer.from(originalHash).toString("hex");
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  const path = join(options.directory, sha256);
  const { media, type, fileName } = mediaContent(message);
  const sizeBytes = Number(media.fileLength ?? 0);
  const mimeType = media.mimetype?.split(";")[0] || "application/octet-stream";
  const extensions: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "application/pdf": "pdf",
  };
  const name = fileName ? basename(fileName) : `${message.key.id}.${extensions[mimeType] ?? "bin"}`;
  const cached = await stat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (cached && (!sizeBytes || cached.size === sizeBytes) && (await hashFile(path)) === sha256)
    return { path, sha256, sizeBytes: cached.size, name, mimeType };
  if (!media.mediaKey?.length || media.fileEncSha256?.length !== 32)
    throw new MediaUnavailableError("The source message lacks the key or encrypted checksum needed to recover media.");
  await checkSpace(options.directory, sizeBytes * 2);
  const url = media.directPath
    ? getUrlFromDirectPath(media.directPath, media.url ? new URL(media.url).host : undefined)
    : media.url;
  if (!url) throw new MediaUnavailableError("The source message lacks a media download location.");
  const response = await options.fetcher(url, {
    headers: { Origin: "https://web.whatsapp.com" },
    signal: options.signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if ([403, 404, 410].includes(response.status))
      throw new MediaUnavailableError(
        `WhatsApp media download returned HTTP ${response.status}; automatic phone recovery is disabled.`,
      );
    throw new ProviderRequestError(502, `WhatsApp media download returned HTTP ${response.status}; retry is pending.`);
  }
  if (!response.body) throw new Error("WhatsApp media response has no body.");
  const temporary = join(options.directory, `${sha256}.${randomUUID()}`);
  const encryptedPath = temporary + ".encrypted";
  const plainPath = temporary + ".partial";
  try {
    const encrypted = await open(encryptedPath, "wx", 0o600);
    const digest = createHash("sha256");
    const reader = response.body.getReader();
    let encryptedSize = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        options.signal.throwIfAborted();
        await checkSpace(options.directory, value.length);
        digest.update(value);
        await encrypted.writeFile(value);
        encryptedSize += value.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
      await encrypted.close();
    }
    if (digest.digest("hex") !== Buffer.from(media.fileEncSha256).toString("hex"))
      throw new Error("WhatsApp encrypted media checksum mismatch.");
    // The protocol appends a ten-byte MAC to the encrypted file. Its bytes
    // were included in the verified encrypted checksum; they are not AES data.
    if (encryptedSize < 26 || (encryptedSize - 10) % 16 !== 0)
      throw new Error("Invalid WhatsApp encrypted media length.");
    const { cipherKey, iv } = await getMediaKeys(media.mediaKey, type);
    const decipher = createDecipheriv("aes-256-cbc", cipherKey, iv);
    const plain = await open(plainPath, "wx", 0o600);
    const plainHash = createHash("sha256");
    let plainSize = 0;
    try {
      const write = async (bytes: Buffer): Promise<void> => {
        options.signal.throwIfAborted();
        await checkSpace(options.directory, bytes.length);
        plainHash.update(bytes);
        plainSize += bytes.length;
        await plain.writeFile(bytes);
      };
      for await (const bytes of createReadStream(encryptedPath, { end: encryptedSize - 11, signal: options.signal }))
        await write(decipher.update(bytes));
      await write(decipher.final());
      if (plainHash.digest("hex") !== sha256 || (sizeBytes && plainSize !== sizeBytes))
        throw new Error("WhatsApp decrypted media checksum or length mismatch.");
      await plain.sync();
    } finally {
      await plain.close();
    }
    await rename(plainPath, path);
    const directory = await open(options.directory, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return { path, sha256, sizeBytes: plainSize, name, mimeType };
  } finally {
    await Promise.all(
      [encryptedPath, plainPath].map((file) =>
        unlink(file).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        }),
      ),
    );
  }
}
