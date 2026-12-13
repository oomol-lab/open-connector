import type { WAMessage } from "@whiskeysockets/baileys";

import { getMediaKeys } from "@whiskeysockets/baileys";
import { createCipheriv, createHash, createHmac } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createProviderFetch } from "../provider-runtime.ts";
import { MediaUnavailableError, recoverMedia } from "./media.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "wa-media-"));
  directories.push(directory);
  const bytes = Buffer.alloc(150_003, 87),
    mediaKey = Buffer.alloc(32, 42);
  const keys = await getMediaKeys(mediaKey, "image");
  const cipher = createCipheriv("aes-256-cbc", keys.cipherKey, keys.iv);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  const mac = createHmac("sha256", keys.macKey!).update(keys.iv).update(ciphertext).digest().subarray(0, 10);
  const encrypted = Buffer.concat([ciphertext, mac]);
  const message: WAMessage = {
    key: { remoteJid: "15550000002@s.whatsapp.net", id: "media", fromMe: false },
    message: {
      imageMessage: {
        url: "https://mmg.whatsapp.net/file",
        mediaKey,
        fileSha256: createHash("sha256").update(bytes).digest(),
        fileEncSha256: createHash("sha256").update(encrypted).digest(),
        fileLength: bytes.length,
        mimetype: "image/jpeg",
      },
    },
  };
  return { directory, bytes, encrypted, message };
}
it("streams and verifies original media, reuses it offline, and repairs a corrupted cache", async () => {
  const f = await fixture();
  const fetcher = vi.fn(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < f.encrypted.length; i += 1237) controller.enqueue(f.encrypted.subarray(i, i + 1237));
            controller.close();
          },
        }),
      ),
  );
  const options = { ...f, fetcher, signal: new AbortController().signal };
  const result = await recoverMedia(options);
  expect(await readFile(result.path)).toEqual(f.bytes);
  expect(result.name).toBe("media.jpg");
  expect(result.sizeBytes).toBe(f.bytes.length);
  await recoverMedia(options);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await writeFile(result.path, Buffer.alloc(f.bytes.length, 0));
  await recoverMedia(options);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await readFile(result.path)).toEqual(f.bytes);
  expect(await readdir(f.directory)).toEqual([result.sha256]);
});
it.each([403, 404, 410])("reports expired HTTP %s media without requesting the phone", async (status) => {
  const f = await fixture();
  const fetcher = vi.fn(async () => new Response(null, { status }));
  await expect(recoverMedia({ ...f, fetcher, signal: new AbortController().signal })).rejects.toBeInstanceOf(
    MediaUnavailableError,
  );
  expect(fetcher).toHaveBeenCalledOnce();
  expect(await readdir(f.directory)).toEqual([]);
});
it("keeps temporary server errors retryable", async () => {
  const f = await fixture();
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
  const error = await recoverMedia({ ...f, fetcher, signal: new AbortController().signal }).catch((error) => error);
  expect(error).not.toBeInstanceOf(MediaUnavailableError);
  expect(error.message).toContain("retry is pending");
});
it("rejects corrupt ciphertext and leaves no incomplete cache entry", async () => {
  const f = await fixture();
  const corrupt = Buffer.from(f.encrypted);
  corrupt[17] ^= 1;
  await expect(
    recoverMedia({
      ...f,
      fetcher: vi.fn(async () => new Response(corrupt)),
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(/checksum/);
  expect(await readdir(f.directory)).toEqual([]);
});
it("checks plaintext integrity independently of ciphertext integrity", async () => {
  const f = await fixture();
  f.message.message!.imageMessage!.fileSha256 = Buffer.alloc(32, 1);
  await expect(
    recoverMedia({
      ...f,
      fetcher: vi.fn(async () => new Response(f.encrypted)),
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(/checksum/);
  expect(await readdir(f.directory)).toEqual([]);
});
it("does not fetch private media targets through the guarded transport", async () => {
  const f = await fixture();
  f.message.message!.imageMessage!.url = "http://127.0.0.1/private";
  const transport = vi.fn();
  await expect(
    recoverMedia({
      ...f,
      fetcher: createProviderFetch({ fetch: transport }),
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
  expect(await readdir(f.directory)).toEqual([]);
});
