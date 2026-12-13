import type { Stats } from "node:fs";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { optionalRecord, requiredRecord, requiredString } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";

export interface ArchiveRow {
  messageId: string;
  selector: Record<string, unknown>;
  raw: Record<string, unknown>;
  batchId: string;
  modifiedAt: number;
  mediaId: string;
}
export interface ArchiveSnapshot {
  exists: boolean;
  rows: ArchiveRow[];
  contactNames: Map<string, string>;
  media: Map<string, Record<string, unknown>>;
  files: Map<string, Stats>;
  latestRun: Record<string, unknown> | null;
  latestExportAt: string | null;
  batchCount: number;
  warnings: string[];
}
interface CachedExport {
  fingerprint: string;
  modifiedAt: number;
  records: Record<string, unknown>[];
}
export function fileFingerprint(stats: Stats): string {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
}

const numberSources = new WeakMap<object, Map<string, string>>();
const hashPattern = /^[a-f0-9]{64}$/;
const batchPattern = /^[a-f0-9]{64}\.jsonl$/;
const manifestPattern = /^[a-f0-9]{64}\.json$/;
const runPattern = /^run-[a-f0-9-]+\.json$/;

/** Preserve WeChat's 64-bit integers; JSON responses later render unsafe integers as strings. */
export function parseExport(text: string): unknown {
  return JSON.parse(text, function (this: object, key: string, value: unknown, context?: { source?: string }) {
    if (typeof value === "number" && context?.source && context.source !== JSON.stringify(value)) {
      let sources = numberSources.get(this);
      if (!sources) {
        sources = new Map();
        numberSources.set(this, sources);
      }
      sources.set(key, context.source);
    }
    if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      if (!context?.source || !/^-?\d+$/.test(context.source)) throw new Error("Invalid export integer");
      return BigInt(context.source);
    }
    return value;
  });
}

/** Match the capture tool's Python compact JSON when binding media to an exact row revision. */
export function captureJson(value: unknown): string {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value))
    return `[${value.map((item, index) => numberSources.get(value)?.get(String(index)) ?? captureJson(item)).join(",")}]`;
  const record = optionalRecord(value);
  if (record) {
    const keys = Object.keys(record).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${numberSources.get(record)?.get(key) ?? captureJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function exportHash(value: unknown): string {
  return createHash("sha256").update(captureJson(value)).digest("hex");
}

/** Read a regular archive file without following a terminal symlink or exceeding a byte limit. */
export async function readArchiveFile(
  path: string,
  maximum: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await file.stat();
    if (!stats.isFile()) throw new ProviderRequestError(400, "Archive entry is not a regular file.");
    if (stats.size > maximum)
      throw new ProviderRequestError(413, `Archive file exceeds the ${maximum}-byte read limit.`);
    const bytes = new Uint8Array(stats.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, Math.min(65536, bytes.length - offset), offset);
      if (!bytesRead) throw new Error("Archive file changed while reading");
      offset += bytesRead;
    }
    const after = await file.stat();
    if (
      fileFingerprint(after) !== fileFingerprint(stats) ||
      fileFingerprint(await lstat(path)) !== fileFingerprint(stats)
    )
      throw new Error("Archive file changed while reading");
    return bytes;
  } finally {
    await file.close();
  }
}

/** Decode a complete batch with the stable IDs used by timeline reads. */
export function batchRows(
  record: Record<string, unknown>,
  name: string,
  modifiedAt: number,
  rowCache: WeakMap<object, ArchiveRow> = new WeakMap<object, ArchiveRow>(),
): ArchiveRow[] {
  if (record.type !== "batch" || record.batch_id !== name.slice(0, -6)) throw new Error("Invalid batch identity");
  const page = requiredRecord(record.data, "batch data");
  const db = requiredString(page.db, "db");
  const table = requiredString(page.table, "table");
  const cursor = requiredRecord(
    parseExport(Buffer.from(requiredString(page.cursor, "cursor"), "base64url").toString("utf8")),
    "cursor",
  );
  const identity = requiredString(cursor.database, "database identity");
  if (cursor.v !== 1 || cursor.table !== table || !hashPattern.test(identity) || !Array.isArray(page.messages))
    throw new Error("Invalid batch cursor or messages");
  const staged: ArchiveRow[] = [];
  for (const item of page.messages) {
    const raw = requiredRecord(item, "message");
    if (typeof raw.local_id !== "number" || !Number.isSafeInteger(raw.local_id) || raw.local_id < 0)
      throw new Error("Invalid local message ID");
    const priorRow = rowCache.get(raw);
    if (priorRow) {
      staged.push(priorRow);
      continue;
    }
    const selector = {
      db,
      table,
      local_id: raw.local_id,
      server_id_str: raw.server_id_str ?? "",
      database_identity: identity,
    };
    const messageId = exportHash({ database_identity: identity, db, table, local_id: raw.local_id });
    const archiveRow: ArchiveRow = {
      messageId,
      selector,
      raw,
      batchId: String(record.batch_id),
      modifiedAt: modifiedAt,
      mediaId: exportHash({ source: selector, message: raw }),
    };
    rowCache.set(raw, archiveRow);
    staged.push(archiveRow);
  }

  return staged;
}

/** On-demand memory cache only. No process, index database, or writes to the received archive. */
export class WechatArchive {
  readonly root: string;
  private cache = new Map<string, CachedExport>();
  private rowCache: WeakMap<object, ArchiveRow> = new WeakMap<object, ArchiveRow>();
  private contacts?: { fingerprint: string; names: Map<string, string> };
  private refreshing?: Promise<ArchiveSnapshot>;

  constructor(root: string) {
    this.root = root;
  }

  async contactNames(): Promise<Map<string, string>> {
    const path = join(this.root, "contacts.json");
    let stats: Stats;
    try {
      stats = await lstat(path);
    } catch (error) {
      if (optionalRecord(error)?.code !== "ENOENT") throw error;
      this.contacts = undefined;
      return new Map();
    }
    if (!stats.isFile()) throw new Error("Contact directory must be a regular file");
    const fingerprint = fileFingerprint(stats);
    if (this.contacts?.fingerprint === fingerprint) return this.contacts.names;
    const bytes = await readArchiveFile(path, 32 * 1024 * 1024);
    const record = requiredRecord(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      "contact directory",
    );
    const names = new Map(Object.entries(record).map(([id, name]) => [id, requiredString(name, "contact name")]));
    this.contacts = { fingerprint, names };
    return names;
  }

  async snapshot(): Promise<ArchiveSnapshot> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.load();
    try {
      return await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }

  async assertDirectory(path: string): Promise<boolean> {
    try {
      if (!(await lstat(path)).isDirectory())
        throw new ProviderRequestError(400, "Archive directories must be real directories, not symlinks.");
      return true;
    } catch (error) {
      if (optionalRecord(error)?.code === "ENOENT") return false;
      throw error;
    }
  }

  private async load(): Promise<ArchiveSnapshot> {
    const result: ArchiveSnapshot = {
      exists: false,
      rows: [],
      contactNames: new Map(),
      media: new Map(),
      files: new Map(),
      latestRun: null,
      latestExportAt: null,
      batchCount: 0,
      warnings: [],
    };
    if (!(await this.assertDirectory(this.root))) {
      this.cache.clear();
      return result;
    }
    result.exists = true;
    result.contactNames = await this.contactNames();
    const seen = new Set<string>();
    const exports: Array<[string, CachedExport]> = [];
    let latest = 0;
    for (const directory of ["", "attachments"]) {
      const absolute = join(this.root, directory);
      if (directory && !(await this.assertDirectory(absolute))) continue;
      for (const entry of await readdir(absolute, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const name = directory ? `${directory}/${entry.name}` : entry.name;
        const isExport = directory
          ? manifestPattern.test(entry.name)
          : batchPattern.test(entry.name) || runPattern.test(entry.name);
        if (!isExport && !(directory && /^[a-f0-9]{64}\.[a-z0-9]+$/.test(entry.name))) continue;
        try {
          if (!entry.isFile()) throw new Error("not a regular file");
          const stats = await lstat(join(this.root, name));
          if (!stats.isFile()) throw new Error("not a regular file");
          result.files.set(name, stats);
          if (!isExport) continue;
          seen.add(name);
          const fingerprint = fileFingerprint(stats);
          let cached = this.cache.get(name);
          if (cached?.fingerprint !== fingerprint) {
            const bytes = await readArchiveFile(join(this.root, name), 64 * 1024 * 1024);
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            const lines = name.endsWith(".jsonl") ? text.split("\n").filter((line) => line.trim()) : [text];
            if (!lines.length) throw new Error("empty export");
            cached = {
              fingerprint,
              modifiedAt: stats.mtimeMs,
              records: lines.map((line) => requiredRecord(parseExport(line), "export")),
            };
            this.cache.set(name, cached);
          }
          exports.push([name, cached]);
          latest = Math.max(latest, stats.mtimeMs);
        } catch (error) {
          this.cache.delete(name);
          result.warnings.push(`Cannot read ${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    for (const name of this.cache.keys()) if (!seen.has(name)) this.cache.delete(name);
    exports.sort((a, b) => a[1].modifiedAt - b[1].modifiedAt || a[0].localeCompare(b[0]));
    const rows = new Map<string, ArchiveRow>();
    for (const [name, file] of exports) {
      for (const record of file.records) {
        try {
          if (name.startsWith("attachments/")) {
            if (record.type !== "media") throw new Error("Expected media manifest");
            result.media.set(name.slice("attachments/".length, -5), record);
          } else if (runPattern.test(name)) {
            if (record.type !== "result") throw new Error("Expected capture result");
            result.latestRun = record;
          } else {
            const staged = batchRows(record, name, file.modifiedAt, this.rowCache);
            const page = requiredRecord(record.data, "batch data");
            for (const row of staged) rows.set(row.messageId, row);
            if (Array.isArray(page.warnings))
              for (const warning of page.warnings) result.warnings.push(`${name}: ${String(warning)}`);
            result.batchCount++;
          }
        } catch (error) {
          result.warnings.push(`Invalid ${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    result.rows = [...rows.values()];
    result.latestExportAt = latest ? new Date(latest).toISOString() : null;
    return result;
  }
}
