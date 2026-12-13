import type { AttachmentRow } from "./database.ts";
import type { ImsgContext } from "./process.ts";

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, realpath, open, mkdtemp, writeFile, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, isAbsolute, sep } from "node:path";
import { promisify } from "node:util";
import { ProviderRequestError } from "../provider-runtime.ts";

const execute = promisify(execFile);

async function attachmentPath(row: AttachmentRow, context: ImsgContext): Promise<string> {
  const root = await realpath(join(dirname(context.databasePath!), "Attachments"));
  const candidate = row.filename.startsWith("~/") ? join(homedir(), row.filename.slice(2)) : row.filename;
  if (!isAbsolute(candidate)) throw new ProviderRequestError(404, "Attachment is not available locally.");
  const path = await realpath(candidate);
  const rel = relative(root, path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ProviderRequestError(403, "Attachment is outside the configured Messages attachment directory.");
  }
  // A database path must not turn a symbolic link into an arbitrary file reader.
  if ((await lstat(candidate)).isSymbolicLink())
    throw new ProviderRequestError(403, "Attachment symbolic links are not supported.");
  return path;
}

export async function attachmentMetadata(row: AttachmentRow, context: ImsgContext): Promise<Record<string, unknown>> {
  let missing = true;
  try {
    missing = !(await stat(await attachmentPath(row, context))).isFile();
  } catch {
    /* Availability is verified again on download. */
  }
  return {
    attachmentId: String(row.attachmentId),
    transfer_name: row.transfer_name,
    uti: row.uti,
    mime_type: row.mime_type,
    total_bytes: row.total_bytes,
    is_sticker: row.is_sticker !== 0,
    missing,
  };
}

/** Original bytes are copied to transit storage; optional PNG previews leave originals intact. */
export async function downloadAttachment(
  row: AttachmentRow,
  context: ImsgContext,
  representation: "original" | "png",
): Promise<unknown> {
  if (!context.transitFiles) throw new ProviderRequestError(503, "Local transit file storage is not configured.");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const path = await attachmentPath(row, context);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile()) throw new ProviderRequestError(400, "Attachment is not a regular file.");
      if (before.size > context.transitFiles.maxBytes)
        throw new ProviderRequestError(413, "Attachment exceeds the configured transit-file size limit.");
      bytes = new Uint8Array(before.size);
      let offset = 0;
      while (offset < bytes.length) {
        context.signal?.throwIfAborted();
        const result = await file.read(bytes, offset, Math.min(65536, bytes.length - offset), offset);
        if (!result.bytesRead) throw new ProviderRequestError(409, "Attachment changed while reading; retry the read.");
        offset += result.bytesRead;
      }
      const after = await file.stat();
      const current = await stat(await attachmentPath(row, context));
      if (
        before.dev !== current.dev ||
        before.ino !== current.ino ||
        before.size !== current.size ||
        before.mtimeMs !== current.mtimeMs ||
        before.ctimeMs !== current.ctimeMs ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      ) {
        throw new ProviderRequestError(409, "Attachment changed while reading; retry the read.");
      }
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof ProviderRequestError) throw error;
    if (context.signal?.aborted) throw new ProviderRequestError(499, "Attachment read was cancelled.");
    throw new ProviderRequestError(404, "Attachment is missing or this host cannot read it.");
  }
  const originalSha256 = createHash("sha256").update(bytes).digest("hex");
  let name = basename(row.transfer_name || row.filename) || "attachment";
  let mimeType = row.mime_type || "application/octet-stream";
  if (representation === "png") {
    if (!["image/heic", "image/heif", "image/jpeg", "image/png"].includes(mimeType))
      throw new ProviderRequestError(400, "PNG previews support HEIC, HEIF, JPEG and PNG images only.");
    const directory = await mkdtemp(join(tmpdir(), "imessage-preview-"));
    try {
      const original = join(directory, "original");
      const output = join(directory, "preview.png");
      await writeFile(original, bytes, { mode: 0o600 });
      await execute("/usr/bin/sips", ["-s", "format", "png", original, "--out", output], {
        timeout: 15000,
        maxBuffer: 65536,
        signal: context.signal,
      });
      if ((await stat(output)).size > context.transitFiles.maxBytes)
        throw new ProviderRequestError(413, "PNG preview exceeds the configured transit-file size limit.");
      bytes = new Uint8Array(await readFile(output));
      name = `${name}.png`;
      mimeType = "image/png";
    } catch (error) {
      if (error instanceof ProviderRequestError) throw error;
      throw new ProviderRequestError(502, "Could not create a PNG preview; the original remains available.");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  const file = await context.transitFiles.create(new File([bytes], name, { type: mimeType }));
  return { file, representation, originalSha256, sha256: createHash("sha256").update(bytes).digest("hex") };
}
