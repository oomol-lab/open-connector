import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileFingerprint } from "./archive.ts";
import { WechatImages } from "./images.ts";
import { withArchiveAttachment } from "./incremental.ts";
import { validateConvertedPng } from "./wxgf.ts";

const executable = process.env.WECHAT_IMAGE_FFMPEG;

let root: string;

function hevc(gray = false, frames = 1): Buffer {
  return execFileSync(executable!, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=64x48:r=10",
    "-frames:v",
    String(frames),
    "-vf",
    gray ? "format=gray" : "format=yuv420p",
    "-c:v",
    "libx265",
    "-x265-params",
    "log-level=error:pools=none:frame-threads=1",
    "-threads",
    "1",
    "-f",
    "hevc",
    "pipe:1",
  ]);
}
function wxgf(parts: Buffer[], width = 64, height = 48, headerLength = 19): Buffer {
  const header = Buffer.alloc(headerLength);
  header.write("wxgf");
  header[4] = headerLength;
  header.writeUInt16BE(2, 5);
  header.writeUInt16BE(width, 7);
  header.writeUInt16BE(height, 9);
  return Buffer.concat([
    header,
    ...parts.flatMap((part) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(part.length);
      return [length, part];
    }),
  ]);
}

async function convert(
  original: Buffer,
  images = new WechatImages({ root: join(root, "converted"), ffmpeg: executable }),
  signal?: AbortSignal,
) {
  const hash = createHash("sha256").update(original).digest("hex"),
    path = "attachments/" + hash + ".wxgf";
  await mkdir(join(root, "attachments"), { recursive: true });
  await writeFile(join(root, path), original);
  return withArchiveAttachment(root, path, fileFingerprint(await lstat(join(root, path))), signal, (source) =>
    images.convert(source, signal),
  );
}

describe.skipIf(!executable)("WXGF conversion with FFmpeg", () => {
  beforeEach(async () => {
    root = await mkdtemp(join(realpathSync(tmpdir()), "wechat-images-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("decodes and crops codec padding, retaining only PNG derivatives and their metadata", async () => {
    const original = wxgf([hevc()], 63, 47);
    const images = new WechatImages({ root: join(root, "converted"), ffmpeg: executable });
    const image = await convert(original, images);
    expect([image.width, image.height]).toEqual([63, 47]);
    await validateConvertedPng(image.path, 63, 47);
    expect(image.sha256).toBe(
      createHash("sha256")
        .update(await readFile(image.path))
        .digest("hex"),
    );
    expect(await readdir(join(root, "converted"))).toEqual(
      expect.arrayContaining([`${image.source_sha256}.png`, `${image.source_sha256}.png.json`]),
    );
    expect((await readdir(join(root, "converted"))).length).toBe(2);
    // A valid cached conversion must remain usable even when FFmpeg is unavailable.
    const cached = await convert(
      original,
      new WechatImages({ root: join(root, "converted"), ffmpeg: "/missing/ffmpeg" }),
    );
    expect(cached.sha256).toEqual(image.sha256);
    await writeFile(image.path, "broken");
    expect((await convert(original, images)).sha256).toEqual(image.sha256);
  });

  it("combines a grayscale mask with the image instead of returning a blank preview", async () => {
    const image = await convert(wxgf([hevc(true), hevc()], 64, 48, 15));
    const bytes = await readFile(image.path);
    expect(bytes[25]).toBe(6); // PNG RGBA.
    const rgba = execFileSync(
      executable!,
      ["-v", "error", "-i", "pipe:0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
      { input: bytes },
    );
    expect(rgba[0]).toBeGreaterThan(200);
    expect(rgba[1]).toBeLessThan(20);
    expect(rgba[3]).toBeGreaterThan(0);
    expect(rgba[3]).toBeLessThan(255);
  });

  it("does not flatten multiple frames or mistake two color images for a mask", async () => {
    await expect(convert(wxgf([hevc(false, 2)]))).rejects.toThrow("Animated WXGF");
    await expect(convert(wxgf([hevc(), hevc()]))).rejects.toThrow("transparency mask");
    expect(await readdir(join(root, "converted"))).toEqual([]);
  });

  it("rejects corrupt codec data and cancellation without publishing unfinished output", async () => {
    const original = wxgf([hevc()]);
    await expect(convert(original, undefined, AbortSignal.abort())).rejects.toThrow();
    await expect(convert(wxgf([Buffer.from([0, 0, 0, 1, 64, 1, 0])]))).rejects.toThrow();
    const images = new WechatImages({ root: join(root, "converted"), ffmpeg: "/missing/ffmpeg" });
    await expect(convert(original, images)).rejects.toThrow("unavailable");
    expect(await readdir(join(root, "converted"))).toEqual([]);
  });

  it("preserves already generated PNG bytes on cache reads", async () => {
    const original = wxgf([hevc()]);
    const images = new WechatImages({ root: join(root, "converted"), ffmpeg: executable });
    const image = await convert(original, images);
    const cached = await convert(original, new WechatImages({ root: images.root, ffmpeg: "/missing/ffmpeg" }));
    expect(cached).toEqual(image);
    expect(
      createHash("sha256")
        .update(await readFile(image.path))
        .digest("hex"),
    ).toEqual(image.sha256);
  });
});
