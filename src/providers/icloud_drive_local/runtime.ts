import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { Dirent, Stats } from "node:fs";

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { optionalInteger, requiredRawString } from "../../core/cast.ts";
import {
  isAbortLikeError,
  providerInputError,
  ProviderRequestError,
  requiredInputString,
} from "../provider-runtime.ts";

const iCloudDriveRootPath = join(homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs");
const iCloudDriveRootLabel = "~/Library/Mobile Documents/com~apple~CloudDocs";
const statPath = "/usr/bin/stat";
const brctlPath = "/usr/bin/brctl";
const localCommandMaxBufferBytes = 64 * 1024;
const statTimeoutMs = 5_000;
const hydrationRequestTimeoutMs = 15_000;
const hydrationAttempts = 3;
const hydrationPollIntervalMs = 500;
const hydrationPollsAfterSuccess = 40;
const hydrationPollsAfterFailure = 4;
const fileReadChunkBytes = 64 * 1024;
const maxSearchEntries = 100_000;
const directoryCollator = new Intl.Collator(undefined, { sensitivity: "base" });
const directoryCursorSchema = z.object({
  path: z.string(),
  order: z.int().min(0).max(3),
  name: z
    .string()
    .min(1)
    .refine((name) => name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0")),
});

type DirectoryPosition = Pick<z.infer<typeof directoryCursorSchema>, "order" | "name">;

export interface ICloudDriveActionContext {
  readonly platform: NodeJS.Platform;
  readonly rootPath: string;
  readonly transitFiles?: TransitFileWriter;
  readonly signal?: AbortSignal;
  readonly isDataless: (absolutePath: string, signal?: AbortSignal) => Promise<boolean>;
  readonly requestHydration: (absolutePath: string, signal?: AbortSignal) => Promise<void>;
  readonly wait: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

interface ResolvedICloudEntry {
  absolutePath: string;
  path: string;
  stats: Stats;
}

interface ICloudDriveFileEntry {
  path: string;
  name: string;
  type: "file" | "directory" | "symlink" | "other";
  sizeBytes: number | null;
  mimeType: string | null;
  createdAt: string;
  modifiedAt: string;
  dataless: boolean | null;
}

interface SearchDirectory {
  path: string;
}

interface LocalCommandResult {
  stdout: string;
  stderr: string;
}

class LocalCommandError extends Error {
  readonly code?: string | number;
  readonly killed: boolean;
  readonly stderr: string;

  constructor(error: Error & { code?: string | number; killed?: boolean }, stderr: string) {
    super(error.message);
    this.name = error.name;
    this.code = error.code;
    this.killed = error.killed === true;
    this.stderr = stderr;
  }
}

/** Build the fixed local runtime context used by the lazy Node.js executor module. */
export function createICloudDriveActionContext(
  transitFiles?: TransitFileWriter,
  signal?: AbortSignal,
): ICloudDriveActionContext {
  return {
    platform: process.platform,
    rootPath: iCloudDriveRootPath,
    transitFiles,
    signal,
    isDataless: readMacDatalessFlag,
    requestHydration: requestMacICloudHydration,
    wait: waitFor,
  };
}

/** Read-only action handlers for the current macOS user's mounted iCloud Drive. */
export const icloudDriveLocalActionHandlers: Record<string, ProviderRuntimeHandler<ICloudDriveActionContext>> = {
  async get_status(_input, context) {
    return getICloudDriveStatus(context);
  },
  async list_directory(input, context) {
    assertMacOs(context);
    const entry = await resolveICloudEntry(context, input.path, true, false);
    if (!entry.stats.isDirectory()) {
      throw new ProviderRequestError(400, `"${displayPath(entry.path)}" is not a directory.`);
    }

    const limit = optionalInteger(input.limit) ?? 200;
    const cursor = input.cursor === undefined ? undefined : parseDirectoryCursor(input.cursor, entry.path);
    const directoryEntries = await readDirectory(entry.absolutePath, entry.path);
    // Resume by sort key so deleting earlier entries (even the cursor entry) cannot skip later ones.
    const remaining = directoryEntries
      .map((child) => ({ order: directoryEntryOrder(child), name: child.name }))
      .filter((child) => !cursor || compareDirectoryPositions(child, cursor) > 0)
      .sort(compareDirectoryPositions);
    const page = remaining.slice(0, limit);

    const entries: ICloudDriveFileEntry[] = [];
    for (const directoryEntry of page) {
      throwIfAborted(context.signal);
      const childPath = appendVirtualPath(entry.path, directoryEntry.name);
      const childStats = await readEntryStats(join(entry.absolutePath, directoryEntry.name), childPath);
      entries.push(fileEntryFromStats(childPath, childStats, null));
    }

    const last = page.at(-1);
    const nextCursor =
      remaining.length > page.length && last
        ? Buffer.from(JSON.stringify({ path: entry.path, ...last })).toString("base64url")
        : null;
    return {
      path: entry.path,
      entries,
      truncated: nextCursor !== null,
      nextCursor,
    };
  },
  async get_file_info(input, context) {
    assertMacOs(context);
    const entry = await resolveICloudEntry(context, input.path, false, true);
    const dataless = entry.stats.isFile() ? await context.isDataless(entry.absolutePath, context.signal) : null;
    return { entry: fileEntryFromStats(entry.path, entry.stats, dataless) };
  },
  async search_files(input, context) {
    assertMacOs(context);
    const query = requiredInputString(input.query, "query");
    const normalizedQuery = query.normalize().toLowerCase();
    const limit = optionalInteger(input.limit) ?? 200;
    const start = await resolveICloudEntry(context, input.path, true, false);
    if (!start.stats.isDirectory()) {
      throw new ProviderRequestError(400, `"${displayPath(start.path)}" is not a directory.`);
    }

    const queue: SearchDirectory[] = [{ path: start.path }];
    const entries: ICloudDriveFileEntry[] = [];
    let scannedEntries = 0;
    let truncated = false;

    while (queue.length > 0) {
      throwIfAborted(context.signal);
      const directory = queue.shift()!;
      const resolvedDirectory = await resolveICloudEntry(context, directory.path, true, false);
      if (!resolvedDirectory.stats.isDirectory()) {
        continue;
      }
      const children = await readDirectory(resolvedDirectory.absolutePath, resolvedDirectory.path);
      children.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));

      for (const child of children) {
        throwIfAborted(context.signal);
        if (scannedEntries >= maxSearchEntries) {
          truncated = true;
          break;
        }

        const childPath = appendVirtualPath(resolvedDirectory.path, child.name);
        const childStats = await readEntryStats(join(resolvedDirectory.absolutePath, child.name), childPath);
        scannedEntries += 1;

        if (child.name.normalize().toLowerCase().includes(normalizedQuery)) {
          entries.push(fileEntryFromStats(childPath, childStats, null));
          if (entries.length >= limit) {
            truncated = true;
            break;
          }
        }

        if (childStats.isDirectory() && !childStats.isSymbolicLink()) {
          queue.push({ path: childPath });
        }
      }

      if (truncated) {
        break;
      }
    }

    return {
      query,
      path: start.path,
      entries,
      scannedEntries,
      truncated,
    };
  },
  async download_file(input, context) {
    assertMacOs(context);
    if (!context.transitFiles) {
      throw new ProviderRequestError(503, "Local transit file storage is not configured.");
    }

    const entry = await resolveICloudEntry(context, input.path, false, false);
    if (!entry.stats.isFile()) {
      throw new ProviderRequestError(400, `"${displayPath(entry.path)}" is not a regular file.`);
    }

    if (await context.isDataless(entry.absolutePath, context.signal)) {
      await hydrateICloudFile(entry, context);
    }

    const readyEntry = await resolveICloudEntry(context, entry.path, false, false);
    if (!readyEntry.stats.isFile()) {
      throw new ProviderRequestError(400, `"${displayPath(entry.path)}" is no longer a regular file.`);
    }
    if (await context.isDataless(readyEntry.absolutePath, context.signal)) {
      throw new ProviderRequestError(504, `iCloud Drive did not hydrate "${displayPath(entry.path)}" in time.`);
    }

    const bytes = await readBoundedLocalFile(
      readyEntry.absolutePath,
      readyEntry.path,
      context.transitFiles.maxBytes,
      context.signal,
    );
    const name = basename(readyEntry.path);
    const mimeType = inferMimeType(name);
    const stored = await context.transitFiles.create(new File([bytes], name, { type: mimeType }));
    return {
      file: {
        fileId: stored.fileId,
        downloadUrl: stored.downloadUrl,
        sizeBytes: stored.sizeBytes,
        name: stored.name,
        mimeType: stored.mimeType,
      },
    };
  },
};

async function getICloudDriveStatus(context: ICloudDriveActionContext): Promise<Record<string, unknown>> {
  if (context.platform !== "darwin") {
    return statusOutput(context, false, false, false, false, "This provider requires macOS.");
  }

  let stats: Stats;
  try {
    stats = await lstat(context.rootPath);
  } catch (error) {
    const code = fileSystemErrorCode(error);
    const reason =
      code === "ENOENT"
        ? "The current user's iCloud Drive mount was not found."
        : "The current user's iCloud Drive mount could not be inspected.";
    return statusOutput(context, true, false, false, await commandExists(brctlPath), reason);
  }

  const rootAvailable = stats.isDirectory() && !stats.isSymbolicLink();
  const rootReadable = rootAvailable && (await pathIsReadable(context.rootPath));
  const hydrationAvailable = await commandExists(brctlPath);
  let reason: string | null = null;
  if (!rootAvailable) {
    reason = "The iCloud Drive mount is not a real directory.";
  } else if (!rootReadable) {
    reason = "The current process cannot read the iCloud Drive mount.";
  } else if (!hydrationAvailable) {
    reason = "The macOS brctl command is unavailable for placeholder hydration.";
  }

  return statusOutput(context, true, rootAvailable, rootReadable, hydrationAvailable, reason);
}

function statusOutput(
  context: ICloudDriveActionContext,
  platformSupported: boolean,
  rootAvailable: boolean,
  rootReadable: boolean,
  hydrationAvailable: boolean,
  reason: string | null,
): Record<string, unknown> {
  return {
    platform: context.platform,
    platformSupported,
    rootPath: iCloudDriveRootLabel,
    rootAvailable,
    rootReadable,
    hydrationAvailable,
    ready: platformSupported && rootAvailable && rootReadable && hydrationAvailable,
    reason,
  };
}

async function resolveICloudEntry(
  context: ICloudDriveActionContext,
  pathInput: unknown,
  allowRoot: boolean,
  allowFinalSymlink: boolean,
): Promise<ResolvedICloudEntry> {
  const path = normalizeVirtualPath(pathInput, allowRoot);
  const rootPath = resolve(context.rootPath);
  if (!isAbsolute(rootPath)) {
    throw new ProviderRequestError(500, "The iCloud Drive root is not an absolute path.");
  }

  const rootStats = await readEntryStats(rootPath, "");
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new ProviderRequestError(503, "The local iCloud Drive root is unavailable.");
  }

  const segments = path ? path.split("/") : [];
  let absolutePath = rootPath;
  let stats = rootStats;
  for (const [index, segment] of segments.entries()) {
    absolutePath = join(absolutePath, segment);
    stats = await readEntryStats(absolutePath, segments.slice(0, index + 1).join("/"));
    const final = index === segments.length - 1;
    if (stats.isSymbolicLink() && (!final || !allowFinalSymlink)) {
      throw new ProviderRequestError(400, `Symbolic links are not followed: "${displayPath(path)}".`);
    }
    if (!final && !stats.isDirectory()) {
      throw new ProviderRequestError(400, `A parent of "${displayPath(path)}" is not a directory.`);
    }
  }

  if (!stats.isSymbolicLink()) {
    const [realRootPath, realTargetPath] = await Promise.all([realpath(rootPath), realpath(absolutePath)]);
    if (!pathIsInside(realRootPath, realTargetPath)) {
      throw new ProviderRequestError(400, "The requested path escapes the iCloud Drive root.");
    }
  }

  return { absolutePath, path, stats };
}

function normalizeVirtualPath(value: unknown, allowRoot: boolean): string {
  if ((value === undefined || value === "") && allowRoot) {
    return "";
  }
  if (typeof value !== "string" || value.length === 0 || !/\S/u.test(value)) {
    throw new ProviderRequestError(400, "path is required.");
  }
  if (value.includes("\0")) {
    throw new ProviderRequestError(400, "path must not contain null bytes.");
  }
  if (value.startsWith("/") || isAbsolute(value)) {
    throw new ProviderRequestError(400, "path must be relative to the iCloud Drive root.");
  }

  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new ProviderRequestError(400, "path must not contain empty or traversal segments.");
  }
  return segments.join("/");
}

function pathIsInside(rootPath: string, targetPath: string): boolean {
  const relativePath = relative(rootPath, targetPath);
  return (
    relativePath === "" || (!relativePath.startsWith(`..${sep}`) && relativePath !== ".." && !isAbsolute(relativePath))
  );
}

async function hydrateICloudFile(entry: ResolvedICloudEntry, context: ICloudDriveActionContext): Promise<void> {
  let lastError: unknown;
  let hadSuccessfulRequest = false;

  for (let attempt = 0; attempt < hydrationAttempts; attempt += 1) {
    throwIfAborted(context.signal);
    if (!(await context.isDataless(entry.absolutePath, context.signal))) {
      await assertReadableRegularFile(entry.absolutePath, entry.path);
      return;
    }

    let requestFailed = false;
    try {
      await context.requestHydration(entry.absolutePath, context.signal);
      hadSuccessfulRequest = true;
    } catch (error) {
      if (error instanceof ProviderRequestError && error.status === 503) {
        throw error;
      }
      lastError = error;
      requestFailed = true;
    }

    const pollCount = requestFailed ? hydrationPollsAfterFailure : hydrationPollsAfterSuccess;
    for (let poll = 0; poll < pollCount; poll += 1) {
      await context.wait(hydrationPollIntervalMs, context.signal);
      if (!(await context.isDataless(entry.absolutePath, context.signal))) {
        await assertReadableRegularFile(entry.absolutePath, entry.path);
        return;
      }
    }
  }

  if (!hadSuccessfulRequest && lastError instanceof ProviderRequestError) {
    throw new ProviderRequestError(502, `iCloud Drive could not hydrate "${displayPath(entry.path)}".`, {
      reason: lastError.message,
    });
  }
  throw new ProviderRequestError(504, `iCloud Drive did not hydrate "${displayPath(entry.path)}" in time.`);
}

async function readMacDatalessFlag(absolutePath: string, signal?: AbortSignal): Promise<boolean> {
  let result: LocalCommandResult;
  try {
    result = await runLocalCommand(statPath, ["-f", "%Sf", absolutePath], statTimeoutMs, signal);
  } catch (error) {
    if (isAbortLikeError(error)) {
      throw cancellationError();
    }
    if (error instanceof LocalCommandError && error.code === "ENOENT") {
      throw new ProviderRequestError(503, "The macOS stat command is unavailable.");
    }
    throw new ProviderRequestError(500, "Could not inspect the iCloud placeholder state.", {
      code: error instanceof LocalCommandError ? error.code : undefined,
    });
  }

  return result.stdout
    .trim()
    .split(/[\s,]+/u)
    .some((flag) => flag.toLowerCase() === "dataless");
}

async function requestMacICloudHydration(absolutePath: string, signal?: AbortSignal): Promise<void> {
  try {
    await runLocalCommand(brctlPath, ["download", absolutePath], hydrationRequestTimeoutMs, signal);
  } catch (error) {
    if (isAbortLikeError(error)) {
      throw cancellationError();
    }
    if (error instanceof LocalCommandError && error.code === "ENOENT") {
      throw new ProviderRequestError(503, "The macOS brctl command is unavailable for iCloud hydration.");
    }
    if (error instanceof LocalCommandError && error.killed) {
      throw new ProviderRequestError(504, "The iCloud hydration request timed out.");
    }
    throw new ProviderRequestError(502, "macOS rejected the iCloud hydration request.", {
      code: error instanceof LocalCommandError ? error.code : undefined,
    });
  }
}

async function runLocalCommand(
  file: string,
  args: string[],
  timeout: number,
  signal?: AbortSignal,
): Promise<LocalCommandResult> {
  return new Promise((resolveCommand, rejectCommand) => {
    execFile(
      file,
      args,
      {
        encoding: "utf8",
        killSignal: "SIGTERM",
        maxBuffer: localCommandMaxBufferBytes,
        signal,
        timeout,
      },
      (error, stdout, stderr) => {
        if (error) {
          rejectCommand(new LocalCommandError(error, stderr));
          return;
        }
        resolveCommand({ stdout, stderr });
      },
    );
  });
}

async function readBoundedLocalFile(
  absolutePath: string,
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  let handle;
  try {
    handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new ProviderRequestError(400, `"${displayPath(path)}" is not a regular file.`);
    }
    if (stats.size > maxBytes) {
      throw new ProviderRequestError(413, `"${displayPath(path)}" exceeds the ${maxBytes} byte transit limit.`);
    }

    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let totalBytes = 0;
    while (true) {
      throwIfAborted(signal);
      const bytesToRead = Math.min(fileReadChunkBytes, maxBytes - totalBytes + 1);
      const buffer = Buffer.allocUnsafe(bytesToRead);
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, null);
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        throw new ProviderRequestError(413, `"${displayPath(path)}" exceeds the ${maxBytes} byte transit limit.`);
      }
      chunks.push(Uint8Array.from(buffer.subarray(0, bytesRead)));
    }

    const output = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch (error) {
    if (error instanceof ProviderRequestError) {
      throw error;
    }
    throw mapFileSystemError(error, path);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function assertReadableRegularFile(absolutePath: string, path: string): Promise<void> {
  let handle;
  try {
    handle = await open(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!(await handle.stat()).isFile()) {
      throw new ProviderRequestError(400, `"${displayPath(path)}" is not a regular file.`);
    }
  } catch (error) {
    if (error instanceof ProviderRequestError) {
      throw error;
    }
    throw mapFileSystemError(error, path);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readEntryStats(absolutePath: string, path: string): Promise<Stats> {
  try {
    return await lstat(absolutePath);
  } catch (error) {
    throw mapFileSystemError(error, path);
  }
}

async function readDirectory(absolutePath: string, path: string): Promise<Dirent[]> {
  try {
    return await readdir(absolutePath, { withFileTypes: true });
  } catch (error) {
    throw mapFileSystemError(error, path);
  }
}

function fileEntryFromStats(path: string, stats: Stats, dataless: boolean | null): ICloudDriveFileEntry {
  const type = fileType(stats);
  return {
    path,
    name: basename(path),
    type,
    sizeBytes: type === "file" ? stats.size : null,
    mimeType: type === "file" ? inferMimeType(path) : null,
    createdAt: stats.birthtime.toISOString(),
    modifiedAt: stats.mtime.toISOString(),
    dataless,
  };
}

function fileType(stats: Stats): ICloudDriveFileEntry["type"] {
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isDirectory()) return "directory";
  if (stats.isFile()) return "file";
  return "other";
}

function parseDirectoryCursor(value: unknown, path: string): DirectoryPosition {
  const cursor = requiredRawString(value, "cursor", providerInputError);
  const bytes = Buffer.from(cursor, "base64url");
  let position: z.infer<typeof directoryCursorSchema>;
  try {
    position = directoryCursorSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    throw providerInputError("Invalid iCloud Drive directory cursor.");
  }
  if (bytes.toString("base64url") !== cursor || position.path !== path) {
    throw providerInputError("cursor must be a nextCursor from the requested directory.");
  }
  return position;
}

function compareDirectoryPositions(left: DirectoryPosition, right: DirectoryPosition): number {
  // Distinct names can compare equally when ignoring case and accents.
  return (
    left.order - right.order ||
    directoryCollator.compare(left.name, right.name) ||
    (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
  );
}

function directoryEntryOrder(entry: Dirent): number {
  if (entry.isDirectory()) return 0;
  if (entry.isFile()) return 1;
  if (entry.isSymbolicLink()) return 2;
  return 3;
}

function inferMimeType(fileName: string): string {
  const extension = extname(fileName).toLowerCase();
  const mimeTypes: Record<string, string> = {
    ".csv": "text/csv",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".html": "text/html",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".json": "application/json",
    ".md": "text/markdown",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
    ".wav": "audio/wav",
    ".webm": "video/webm",
    ".webp": "image/webp",
    ".xml": "application/xml",
    ".zip": "application/zip",
  };
  return mimeTypes[extension] ?? "application/octet-stream";
}

async function pathIsReadable(path: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function commandExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(milliseconds: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolveWait, rejectWait) => {
    const timeout = setTimeout(finish, milliseconds);
    const abort = (): void => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
      rejectWait(cancellationError());
    };
    function finish(): void {
      signal?.removeEventListener("abort", abort);
      resolveWait();
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function appendVirtualPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

function displayPath(path: string): string {
  return path || "/";
}

function assertMacOs(context: ICloudDriveActionContext): void {
  if (context.platform !== "darwin") {
    throw new ProviderRequestError(503, "The local iCloud Drive provider requires macOS.");
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw cancellationError();
  }
}

function cancellationError(): ProviderRequestError {
  return new ProviderRequestError(503, "The local iCloud Drive read was cancelled.");
}

function mapFileSystemError(error: unknown, path: string): ProviderRequestError {
  const code = fileSystemErrorCode(error);
  if (code === "ENOENT") {
    return new ProviderRequestError(404, `iCloud Drive path not found: "${displayPath(path)}".`);
  }
  if (code === "ENOTDIR") {
    return new ProviderRequestError(400, `A parent of "${displayPath(path)}" is not a directory.`);
  }
  if (code === "EACCES" || code === "EPERM") {
    return new ProviderRequestError(403, `The current process cannot read "${displayPath(path)}".`);
  }
  if (code === "ELOOP") {
    return new ProviderRequestError(400, `Symbolic links are not followed: "${displayPath(path)}".`);
  }
  return new ProviderRequestError(500, `Could not read "${displayPath(path)}" from iCloud Drive.`, { code });
}

function fileSystemErrorCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}
