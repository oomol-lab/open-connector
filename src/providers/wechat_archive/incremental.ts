import type { ArchiveRow, ArchiveSnapshot, WechatArchive } from "./archive.ts";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join, parse, resolve } from "node:path";
import { optionalRecord, requiredRecord } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { batchRows, fileFingerprint, parseExport, readArchiveFile } from "./archive.ts";

export interface InventoryEntry {
  path: string;
  fingerprint: string;
  mtimeMs: number;
}
export interface BatchExport {
  snapshot: ArchiveSnapshot;
  dependencies: Map<string, Record<string, string | null>>;
}
const batchName = /^[a-f0-9]{64}\.jsonl$/;
const mediaName = /^attachments\/[a-f0-9]{64}\.[a-z0-9]+$/;

/** Reject symlinks in every ancestor, including the configured root. */
async function directories(root: string, media = false): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const target = resolve(root, media ? "attachments" : ".");
  let path = parse(target).root;
  for (const segment of target.slice(path.length).split("/")) {
    path = join(path, segment);
    const stat = await lstat(path);
    if (!stat.isDirectory()) throw new Error("Archive path must contain real directories, not symlinks");
    result.set(path, `${stat.dev}:${stat.ino}`);
  }
  return result;
}
async function checkDirectories(before: Map<string, string>): Promise<void> {
  for (const [path, identity] of before) {
    const stat = await lstat(path);
    if (!stat.isDirectory() || `${stat.dev}:${stat.ino}` !== identity) throw new Error("Archive directory changed");
  }
}
async function statFile(root: string, path: string): Promise<Stats | null> {
  if (!batchName.test(path) && !mediaName.test(path)) throw new Error("Invalid archive file path");
  try {
    const stat = await lstat(join(root, path));
    if (!stat.isFile()) throw new Error("Archive entry must be a regular file, not a symlink");
    return stat;
  } catch (error) {
    if (optionalRecord(error)?.code === "ENOENT") return null;
    throw error;
  }
}

/** Metadata only: no file opens, JSON parsing, or message traversal. */
export async function archiveInventory(root: string): Promise<{ available: boolean; files: InventoryEntry[] }> {
  try {
    await lstat(root);
  } catch (error) {
    if (optionalRecord(error)?.code === "ENOENT") return { available: false, files: [] };
    throw error;
  }
  const guard = await directories(root);
  const files: InventoryEntry[] = [];
  for (const directory of ["", "attachments"]) {
    let entries;
    try {
      if (directory) for (const [path, identity] of await directories(root, true)) guard.set(path, identity);
      entries = await readdir(join(root, directory), { withFileTypes: true });
    } catch (error) {
      if (optionalRecord(error)?.code === "ENOENT" && directory) continue;
      throw error;
    }
    const paths = entries
      .map((entry) => (directory ? `${directory}/${entry.name}` : entry.name))
      .filter((path) => batchName.test(path) || mediaName.test(path));
    // Bound filesystem concurrency; inventory cost is proportional to files, never messages.
    for (let offset = 0; offset < paths.length; offset += 32) {
      await Promise.all(
        paths.slice(offset, offset + 32).map(async (path) => {
          const stat = await statFile(root, path);
          if (!stat) throw new Error("Archive entry disappeared during inventory");
          files.push({ path, fingerprint: fileFingerprint(stat), mtimeMs: stat.mtimeMs });
        }),
      );
    }
  }
  await checkDirectories(guard);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { available: files.some((file) => batchName.test(file.path)), files };
}

/** Read only the requested batch and media dependencies of its selected rows. */
export async function exportBatch(
  archive: WechatArchive,
  path: string,
  fingerprint: string,
  ids?: string[],
): Promise<BatchExport> {
  const root = archive.root;
  if (!batchName.test(path)) throw new Error("Invalid batch path");
  const guard = await directories(root);
  const stat = await statFile(root, path);
  if (!stat || fileFingerprint(stat) !== fingerprint) throw new Error("Batch changed since inventory");
  const bytes = await readArchiveFile(join(root, path), Number.MAX_SAFE_INTEGER);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!text.endsWith("\n")) throw new Error("Incomplete JSONL export (missing final newline)");
  const rows = new Map<string, ArchiveRow>();
  for (const line of text.split("\n").filter((line) => line.trim())) {
    for (const row of batchRows(requiredRecord(parseExport(line), "batch"), path, stat.mtimeMs))
      rows.set(row.messageId, row);
  }
  if (!rows.size) throw new Error("Empty batch export");
  const selected = ids ? new Set(ids) : null;
  if (selected && [...selected].some((id) => !rows.has(id))) throw new Error("Selected message missing from batch");
  const snapshot: ArchiveSnapshot = {
    exists: true,
    contactNames: await archive.contactNames(),
    rows: [...rows.values()].filter((row) => !selected || selected.has(row.messageId)),
    media: new Map(),
    files: new Map(),
    latestRun: null,
    latestExportAt: null,
    batchCount: 1,
    warnings: [],
  };
  const dependencies = new Map<string, Record<string, string | null>>();
  const invalidMedia = new Set<string>();
  let mediaDirectory = false;
  try {
    for (const [path, identity] of await directories(root, true)) guard.set(path, identity);
    mediaDirectory = true;
  } catch (error) {
    if (optionalRecord(error)?.code !== "ENOENT") throw error;
  }
  for (const row of snapshot.rows) {
    const manifestPath = `attachments/${row.mediaId}.json`;
    const deps: Record<string, string | null> = {};
    dependencies.set(row.messageId, deps);
    try {
      const manifestStat = mediaDirectory ? await statFile(root, manifestPath) : null;
      deps[manifestPath] = manifestStat ? fileFingerprint(manifestStat) : null;
      if (!manifestStat) continue;
      const manifest = requiredRecord(
        parseExport(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await readArchiveFile(join(root, manifestPath), Number.MAX_SAFE_INTEGER),
          ),
        ),
        "media manifest",
      );
      if (manifest.type !== "media") throw new Error("Invalid media manifest");
      snapshot.media.set(row.mediaId, manifest);
      const stored = optionalRecord(manifest.stored);
      if (stored) {
        if (
          typeof stored.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(stored.sha256) ||
          typeof stored.format !== "string" ||
          !/^[a-z0-9]+$/.test(stored.format)
        )
          throw new Error("Invalid media payload identity");
        const payloadPath = `attachments/${stored.sha256}.${stored.format}`;
        const payloadStat = await statFile(root, payloadPath);
        deps[payloadPath] = payloadStat ? fileFingerprint(payloadStat) : null;
        if (payloadStat) snapshot.files.set(payloadPath, payloadStat);
      }
    } catch (error) {
      // Text can be committed while a broken media dependency remains unacknowledged.
      invalidMedia.add(manifestPath);
      snapshot.media.delete(row.mediaId);
      for (const key of Object.keys(deps)) delete deps[key];
      deps[manifestPath] = null;
      snapshot.warnings.push(
        `Media needs retry: ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  // Check the requested generation and all dependencies again after parsing.
  if (fileFingerprint((await statFile(root, path))!) !== fingerprint) throw new Error("Batch changed while exporting");
  for (const deps of dependencies.values())
    for (const [path, version] of Object.entries(deps)) {
      if (invalidMedia.has(path)) continue;
      const stat = await statFile(root, path);
      if ((stat ? fileFingerprint(stat) : null) !== version) throw new Error("Media changed while exporting");
    }
  await checkDirectories(guard);
  return { snapshot, dependencies };
}

export interface ArchiveAttachment {
  file: FileHandle;
  size: number;
  hash: string;
  wxgf: boolean;
  body: ReadableStream<Uint8Array>;
  verifyRevision(): Promise<void>;
}

/** Hold one regular file open through transfer or conversion. Only publish a complete, unchanged revision. */
export async function withArchiveAttachment<T>(
  root: string,
  path: string,
  fingerprint: string,
  signal: AbortSignal | undefined,
  use: (attachment: ArchiveAttachment) => Promise<T>,
): Promise<T> {
  if (!mediaName.test(path)) throw new Error("Invalid attachment path");
  const guard = await directories(root, true);
  const file = await open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    const verifyRevision = async () => {
      signal?.throwIfAborted();
      const current = await statFile(root, path);
      if (!current || fileFingerprint(current) !== fingerprint || fileFingerprint(await file.stat()) !== fingerprint)
        throw new Error("Attachment changed during download");
      await checkDirectories(guard);
    };
    if (!stats.isFile() || fileFingerprint(stats) !== fingerprint) throw new Error("Attachment changed since export");
    await verifyRevision();
    const prefix = Buffer.alloc(4);
    await file.read(prefix, 0, 4, 0);
    const hash = parse(path).name,
      digest = createHash("sha256");
    let offset = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          signal?.throwIfAborted();
          if (offset === stats.size) {
            if (digest.digest("hex") !== hash)
              throw new ProviderRequestError(409, "Attachment bytes do not match their exported hash.");
            await verifyRevision();
            controller.close();
            return;
          }
          const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, stats.size - offset));
          const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
          if (!bytesRead) throw new Error("Attachment changed during download");
          offset += bytesRead;
          const chunk = buffer.subarray(0, bytesRead);
          digest.update(chunk);
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const wxgf = path.endsWith(".wxgf") || prefix.equals(Buffer.from("wxgf"));
    if (wxgf) await body.pipeTo(new WritableStream(), { signal });
    return await use({ file, size: stats.size, hash, wxgf, body, verifyRevision });
  } finally {
    await file.close();
  }
}
