import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";

import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { optionalInteger, optionalRecord, optionalString, requiredString } from "../../core/cast.ts";
import { ProviderRequestError } from "../provider-runtime.ts";

export interface HermesContext {
  root: string;
  transitFiles?: TransitFileWriter;
}
interface MediaReference {
  reference: string;
  name: string;
  mimeType: string;
}
const sessionSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  source: z.string(),
  parent_session_id: z.string().nullable(),
  started_at: z.number(),
  updated_at: z.number(),
  archived: z.number(),
});
const messageSchema = z.object({
  id: z.number(),
  session_id: z.string(),
  role: z.string(),
  content: z.string().nullable(),
  timestamp: z.number(),
  active: z.number().nullable(),
  compacted: z.number(),
  tool_name: z.string().nullable(),
  tool_calls: z.string().nullable(),
  finish_reason: z.string().nullable(),
  display_kind: z.string().nullable(),
  phase: z.string().nullable(),
  session_hidden: z.number(),
});
const sessionsQuery = `SELECT s.id,s.title,s.source,s.parent_session_id,s.started_at,s.archived,
  MAX(s.started_at,COALESCE(s.ended_at,0),COALESCE(s.last_activity_at,0),COALESCE((SELECT MAX(timestamp) FROM messages WHERE session_id=s.id),0)) updated_at FROM sessions s`;
const messagesQuery = `SELECT id,session_id,role,content,timestamp,active,compacted,tool_name,tool_calls,
  finish_reason,display_kind,
  CASE WHEN json_valid(codex_message_items) THEN json_extract(codex_message_items,'$[#-1].phase') END phase,
  (SELECT hidden FROM sessions WHERE sessions.id=messages.session_id) session_hidden
  FROM messages`;

async function regularPath(path: string): Promise<void> {
  const absolute = resolve(path);
  let current = parse(absolute).root;
  // Validate parents before touching a child: lstat(child) would otherwise
  // traverse a symlinked parent before we had a chance to reject it.
  for (const segment of absolute.slice(current.length).split(sep)) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink())
      throw new ProviderRequestError(403, "Hermes source paths must not contain symlinks.");
  }
  if (!(await lstat(path)).isFile()) throw new ProviderRequestError(404, "Hermes source file is unavailable.");
}
async function database(context: HermesContext): Promise<DatabaseSync> {
  if (!isAbsolute(context.root))
    throw new ProviderRequestError(400, "Hermes home must be an absolute local directory.");
  const path = join(context.root, "state.db");
  await regularPath(path);
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=5000;");
  return db;
}
function pageSize(input: Record<string, unknown>): number {
  const value = input.limit === undefined ? 100 : optionalInteger(input.limit);
  if (value === undefined || value < 1 || value > 200)
    throw new ProviderRequestError(400, "Page size must be between 1 and 200.");
  return value;
}
function messageId(input: unknown): number {
  const value = requiredString(input, "message ID");
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new ProviderRequestError(400, "Invalid message ID.");
  return Number(value);
}
function conversation(value: unknown): object {
  const row = sessionSchema.parse(value);
  return {
    id: row.id,
    title: row.title || "Hermes conversation",
    source: row.source,
    parentId: row.parent_session_id,
    createdAt: new Date(row.started_at * 1000).toISOString(),
    updatedAt: new Date(row.updated_at * 1000).toISOString(),
    archived: !!row.archived,
  };
}
/** Preserve text parts while identifying media references; never treat prose as a filesystem path. */
export function decodeContent(content: string | null): { text: string; media: MediaReference[] } {
  if (!content) return { text: "", media: [] };
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { text: content, media: [] };
  }
  if (!Array.isArray(value)) return { text: content, media: [] };
  const text: string[] = [],
    media: MediaReference[] = [];
  for (const part of value) {
    if (typeof part === "string") {
      text.push(part);
      continue;
    }
    const item = optionalRecord(part);
    if (!item) continue;
    if (typeof item.text === "string") text.push(item.text);
    const image = optionalRecord(item.image_url);
    const ref = optionalString(image?.url) || (item.type === "image_url" ? optionalString(item.image_url) : undefined);
    if (ref) media.push({ reference: ref, name: "image", mimeType: "image/*" });
    if (item.type === "file") {
      const file = optionalRecord(item.file);
      const path = optionalString(file?.path);
      if (path)
        media.push({
          reference: path,
          name: optionalString(file?.filename) || basename(path),
          mimeType: optionalString(file?.mime_type) || "application/octet-stream",
        });
    }
  }
  return { text: text.join("\n"), media };
}
async function mediaPath(root: string, media: MediaReference): Promise<string | null> {
  let path: string;
  try {
    path = media.reference.startsWith("file://") ? fileURLToPath(media.reference) : media.reference;
  } catch {
    return null;
  }
  if (!isAbsolute(path) || path.split(sep).includes("..")) return null;
  const rel = relative(resolve(root), resolve(path));
  const [first, second] = rel.split(sep);
  // Only media subdirectories are eligible. Other caches may contain tool output.
  const allowed =
    first === "cache"
      ? ["images", "audio", "videos", "documents", "screenshots"].includes(second ?? "")
      : [
          "attachments",
          "images",
          "image_cache",
          "audio_cache",
          "document_cache",
          "video_cache",
          "browser_screenshots",
        ].includes(first ?? "");
  if (!allowed || isAbsolute(rel)) return null;
  try {
    await regularPath(path);
    return path;
  } catch {
    return null;
  }
}
export const hermesHandlers: Record<string, ProviderRuntimeHandler<HermesContext>> = {
  async get_profile(_input, context) {
    const db = await database(context);
    try {
      const installation = join(context.root, "install_id");
      await regularPath(installation);
      const id = (await readFile(installation, "utf8")).trim();
      if (!id) throw new ProviderRequestError(400, "Hermes installation identity is missing.");
      return {
        accountId: `hermes:${createHash("sha256").update(id).digest("hex")}`,
        displayName: "Local Hermes",
        conversations: Number(db.prepare("SELECT COUNT(*) n FROM sessions").get()!.n),
      };
    } finally {
      db.close();
    }
  },
  async list_conversations(input, context) {
    const limit = pageSize(input);
    const db = await database(context);
    try {
      const rows = db
        .prepare(`${sessionsQuery} WHERE s.id > ? ORDER BY s.id LIMIT ?`)
        .all(optionalString(input.cursor) || "", limit + 1);
      return {
        conversations: rows.slice(0, limit).map(conversation),
        nextCursor: rows.length > limit ? String(rows[limit - 1]!.id) : null,
      };
    } finally {
      db.close();
    }
  },
  async get_conversation(input, context) {
    const db = await database(context);
    try {
      const row = db
        .prepare(`${sessionsQuery} WHERE s.id=?`)
        .get(requiredString(input.conversationId, "conversationId"));
      if (!row) throw new ProviderRequestError(404, "Hermes conversation is no longer available.");
      return conversation(row);
    } finally {
      db.close();
    }
  },
  async list_messages(input, context) {
    const limit = pageSize(input);
    const db = await database(context);
    try {
      const id = requiredString(input.conversationId, "conversationId");
      if (!db.prepare("SELECT 1 FROM sessions WHERE id=?").get(id))
        throw new ProviderRequestError(404, "Hermes conversation is no longer available.");
      const rows = db
        .prepare(`${messagesQuery} WHERE session_id=? AND id>? ORDER BY id LIMIT ?`)
        .all(id, input.cursor === undefined ? 0 : messageId(input.cursor), limit + 1)
        .map((row) => messageSchema.parse(row));
      const messages = [];
      for (const row of rows.slice(0, limit)) {
        const decoded = decodeContent(row.content),
          attachments = [];
        for (const [index, item] of decoded.media.entries())
          attachments.push({
            index,
            name: item.name,
            mimeType: item.mimeType,
            available: !!(await mediaPath(context.root, item)),
          });
        messages.push({
          id: String(row.id),
          conversationId: id,
          role: row.role,
          text: decoded.text,
          createdAt: new Date(row.timestamp * 1000).toISOString(),
          active: row.active !== 0,
          compacted: !!row.compacted,
          toolName: row.tool_name,
          toolCalls: row.tool_calls,
          finishReason: row.finish_reason,
          displayKind: row.display_kind,
          phase: row.phase,
          sessionHidden: !!row.session_hidden,
          attachments,
        });
      }
      return { messages, nextCursor: rows.length > limit ? String(rows[limit - 1]!.id) : null };
    } finally {
      db.close();
    }
  },
  async export_messages(input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Temporary file service is unavailable.");
    const page = await hermesHandlers.list_messages!(input, context);
    return context.transitFiles.create(new File([JSON.stringify(page)], "messages.json", { type: "application/json" }));
  },
  async download_attachment(input, context) {
    if (!context.transitFiles) throw new ProviderRequestError(503, "Temporary file service is unavailable.");
    const db = await database(context);
    try {
      const row = db.prepare(`${messagesQuery} WHERE id=?`).get(messageId(input.messageId));
      if (!row) throw new ProviderRequestError(404, "Hermes message is no longer available.");
      const index = optionalInteger(input.index);
      const media =
        index !== undefined && index >= 0 ? decodeContent(messageSchema.parse(row).content).media[index] : undefined;
      const path = media ? await mediaPath(context.root, media) : null;
      if (!path || !media)
        throw new ProviderRequestError(404, "Attachment is not available in the local Hermes media store.");
      const blob = await openAsBlob(path, { type: media.mimeType });
      return context.transitFiles.create(new File([blob], basename(path), { type: blob.type }));
    } finally {
      db.close();
    }
  },
};
