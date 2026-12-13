import type { ArchiveAttachment } from "./incremental.ts";

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { optionalRecord } from "../../core/cast.ts";
import { readArchiveFile } from "./archive.ts";
import { decodeWxgf, validateConvertedPng } from "./wxgf.ts";

interface ImageMetadata {
  source_sha256: string;
  sha256: string;
  width: number;
  height: number;
  size_bytes: number;
}
export interface ConvertedImage extends ImageMetadata {
  path: string;
}
interface ImageOptions {
  root?: string;
  ffmpeg?: string;
}

async function checksum(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

/** Stores only PNG derivatives. WXGF bytes stay in the original archive. */
export class WechatImages {
  readonly root: string;
  private readonly executable: string;
  constructor(options: ImageOptions = {}) {
    this.root = resolve(
      options.root ?? join(process.env.OOMOL_CONNECT_DATA_DIR ?? join(process.cwd(), "data"), "wechat-images", "v1"),
    );
    this.executable = options.ffmpeg ?? process.env.WECHAT_IMAGE_FFMPEG ?? "ffmpeg";
  }
  async convert(source: ArchiveAttachment, signal?: AbortSignal): Promise<ConvertedImage> {
    signal?.throwIfAborted();
    const path = join(this.root, source.hash + ".png");
    try {
      const metadata = JSON.parse(
        Buffer.from(await readArchiveFile(path + ".json", 4096, signal)).toString(),
      ) as ImageMetadata;
      if (
        metadata.source_sha256 === source.hash &&
        metadata.size_bytes === (await stat(path)).size &&
        metadata.sha256 === (await checksum(path, signal))
      ) {
        await validateConvertedPng(path, metadata.width, metadata.height);
        await source.verifyRevision();
        return { ...metadata, path };
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (optionalRecord(error)?.code === "EACCES") throw error;
    }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(this.root, ".convert-"));
    try {
      const image = await decodeWxgf(source.file, source.size, dir, this.executable, signal);
      const metadata: ImageMetadata = {
        source_sha256: source.hash,
        sha256: await checksum(image.path, signal),
        size_bytes: (await stat(image.path)).size,
        width: image.width,
        height: image.height,
      };
      await source.verifyRevision();
      await writeFile(join(dir, "metadata.json"), JSON.stringify(metadata), { flag: "wx", mode: 0o600, signal });
      await rename(image.path, path);
      await rename(join(dir, "metadata.json"), path + ".json");
      return { ...metadata, path };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
