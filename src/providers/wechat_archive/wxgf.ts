import type { FileHandle } from "node:fs/promises";
import type { Writable } from "node:stream";

import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

interface Dimensions {
  width: number;
  height: number;
}
interface PngFrame extends Dimensions {
  path: string;
  colorType: number;
}
interface Partition {
  start: number;
  length: number;
}
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

async function readAt(file: FileHandle, offset: number, length: number): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  let n = 0;
  while (n < length) {
    const { bytesRead } = await file.read(bytes, n, length - n, offset + n);
    if (!bytesRead) throw new Error("Unexpected end of WeChat image");
    n += bytesRead;
  }
  return bytes;
}

/** Read only PNG chunk headers. Anything after the first frame is an unsupported second frame or corrupt output. */
async function pngFrame(path: string): Promise<PngFrame> {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const header = await readAt(file, 0, 33);
    if (
      !header.subarray(0, 8).equals(pngSignature) ||
      header.readUInt32BE(8) !== 13 ||
      header.toString("ascii", 12, 16) !== "IHDR"
    )
      throw new Error("Invalid converted PNG header");
    const width = header.readUInt32BE(16),
      height = header.readUInt32BE(20);
    if (!width || !height) throw new Error("Invalid converted PNG dimensions");
    for (let at = 33; at + 12 <= size;) {
      const chunk = await readAt(file, at, 8);
      const length = chunk.readUInt32BE(0);
      at += 12 + length;
      if (at > size) throw new Error("Truncated converted PNG");
      if (chunk.toString("ascii", 4, 8) === "IEND") {
        if (length !== 0) throw new Error("Invalid converted PNG end");
        if (at !== size) throw new Error("Animated WXGF is not supported yet; the synced original is retained");
        return { path, width, height, colorType: header[25]! };
      }
    }
    throw new Error("Incomplete converted PNG");
  } finally {
    await file.close();
  }
}

export async function validateConvertedPng(path: string, width: number, height: number): Promise<void> {
  const frame = await pngFrame(path);
  if (frame.width !== width || frame.height !== height) throw new Error("Converted PNG dimensions do not match");
}

/** Search for length-prefixed HEVC partitions without loading their payloads. */
async function partitions(file: FileHandle, size: number, cursor: number, signal?: AbortSignal): Promise<Partition[]> {
  const result: Partition[] = [];
  const marker = Buffer.from([0, 0, 1]);
  while (cursor + 3 <= size) {
    signal?.throwIfAborted();
    // Five preceding bytes cover the optional zero and the four-byte partition length.
    const base = Math.max(0, cursor - 5);
    const window = await readAt(file, base, Math.min(size - base, 65536));
    let match = window.indexOf(marker, cursor - base);
    while (match >= 0) {
      const localStart = window[match - 1] === 0 ? match - 1 : match;
      const start = base + localStart;
      const length = localStart >= 4 ? window.readUInt32BE(localStart - 4) : 0;
      if (length >= match - localStart + 3 && start + length <= size) {
        result.push({ start, length });
        if (result.length > 2) throw new Error("Animated WXGF is not supported yet; the synced original is retained");
        cursor = start + length;
        break;
      }
      match = window.indexOf(marker, match + 3);
    }
    if (match < 0) cursor = base + window.length - 2;
  }
  if (!result.length) throw new Error("WXGF contains no readable HEVC partitions");
  return result;
}

async function* readPartition(file: FileHandle, part: Partition) {
  for (let offset = 0; offset < part.length;) {
    const bytes = await readAt(file, part.start + offset, Math.min(65536, part.length - offset));
    offset += bytes.length;
    yield bytes;
  }
}

async function ffmpeg(executable: string, args: string[], inputs: Readable[], output: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(60_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const child = spawn(executable, ["-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", ...args], {
    stdio: inputs.length === 2 ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
    signal: stop,
    killSignal: "SIGKILL",
  });
  let stderr = "";
  child.stderr!.on("data", (s: Buffer) => {
    if (stderr.length < 4096) stderr += s.toString().slice(0, 4096 - stderr.length);
  });
  let startupError: Error | undefined;
  child.on("error", (e) => {
    startupError = e;
  });
  const exit = new Promise<void>((resolve, reject) =>
    child.once("close", (code) => {
      if (startupError) reject(new Error("WeChat image converter unavailable or cancelled", { cause: startupError }));
      else if (code !== 0) reject(new Error("WXGF decoding failed: " + (stderr.trim() || "FFmpeg exit " + code)));
      else resolve();
    }),
  );
  const tasks = [
    exit,
    pipeline(child.stdout!, createWriteStream(output, { flags: "wx", mode: 0o600 }), { signal: stop }),
    ...inputs.map((input, i) =>
      pipeline(input, child.stdio[i === 0 ? 0 : 3] as Writable, { signal: stop }).catch((e) => {
        if (e.code !== "EPIPE" && e.code !== "ERR_STREAM_PREMATURE_CLOSE") throw e;
      }),
    ),
  ];
  try {
    await Promise.all(tasks);
  } catch (error) {
    child.kill("SIGKILL");
    await Promise.allSettled(tasks);
    throw startupError ? new Error("WeChat image converter unavailable or cancelled", { cause: startupError }) : error;
  }
}

export async function decodeWxgf(
  file: FileHandle,
  size: number,
  directory: string,
  executable: string,
  signal?: AbortSignal,
): Promise<PngFrame> {
  signal?.throwIfAborted();
  const header = await readAt(file, 0, 15);
  if (
    header.toString("ascii", 0, 4) !== "wxgf" ||
    header[4]! < 15 ||
    header[4]! >= size ||
    header.readUInt16BE(5) !== 2
  )
    throw new Error("Unsupported or malformed WXGF header");
  const width = header.readUInt16BE(7),
    height = header.readUInt16BE(9);
  if (!width || !height || width * height > 64 * 1024 * 1024) throw new Error("Invalid or oversized WXGF dimensions");
  const frames: PngFrame[] = [];
  for (const part of await partitions(file, size, header[4]!, signal)) {
    const output = join(directory, `frame-${frames.length}.png`);
    await ffmpeg(
      executable,
      [
        "-protocol_whitelist",
        "pipe",
        "-err_detect",
        "explode",
        "-threads",
        "1",
        "-f",
        "hevc",
        "-i",
        "pipe:0",
        "-frames:v",
        "2",
        "-fps_mode",
        "passthrough",
        "-threads",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "pipe:1",
      ],
      [Readable.from(readPartition(file, part))],
      output,
      signal,
    );
    const frame = await pngFrame(output);
    if (frame.width < width || frame.width > width + 1 || frame.height < height || frame.height > height + 1)
      throw new Error("WXGF container and decoded dimensions disagree");
    frames.push(frame);
  }
  const image = frames.at(-1)!;
  const mask = frames.length === 2 ? frames[0] : undefined;
  if (
    mask &&
    (mask.colorType !== 0 || image.colorType !== 2 || mask.width !== image.width || mask.height !== image.height)
  )
    throw new Error("Unsupported WXGF partitions; cannot safely identify the transparency mask");
  if (!mask && image.width === width && image.height === height) return image;
  const args = ["-protocol_whitelist", "pipe", "-f", "image2pipe", "-c:v", "png", "-i", "pipe:0"];
  if (mask) args.push("-protocol_whitelist", "pipe", "-f", "image2pipe", "-c:v", "png", "-i", "pipe:3");
  args.push(
    "-filter_complex",
    `${mask ? "[0:v][1:v]alphamerge," : "[0:v]"}crop=${width}:${height}:0:0:exact=1[out]`,
    "-map",
    "[out]",
    "-frames:v",
    "1",
    "-threads",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
    "pipe:1",
  );
  const output = join(directory, "output.png");
  await ffmpeg(
    executable,
    args,
    [createReadStream(image.path), ...(mask ? [createReadStream(mask.path)] : [])],
    output,
    signal,
  );
  await validateConvertedPng(output, width, height);
  return { path: output, width, height, colorType: mask ? 6 : image.colorType };
}
