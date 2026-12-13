import type { ImsgContext } from "./process.ts";

import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ProviderRequestError } from "../provider-runtime.ts";
import { imsgError } from "./process.ts";

export interface AttachmentRow {
  attachmentId: number;
  filename: string;
  transfer_name: string;
  uti: string;
  mime_type: string;
  total_bytes: number;
  is_sticker: number;
}

const attachmentRow: z.ZodType<AttachmentRow> = z.object({
  attachmentId: z.number().int().positive(),
  filename: z.string(),
  transfer_name: z.string(),
  uti: z.string(),
  mime_type: z.string(),
  total_bytes: z.number().int().nonnegative(),
  is_sticker: z.number(),
});

// Zero identifies a retained message with no chat association, never a wildcard.
const messageScope = `m.guid=? AND (
  (?=0 AND NOT EXISTS (SELECT 1 FROM chat_message_join c WHERE c.message_id=m.ROWID))
  OR EXISTS (SELECT 1 FROM chat_message_join c WHERE c.message_id=m.ROWID AND c.chat_id=?)
)`;

/** Database identity scopes pagination to the configured local file, not an Apple account. */
export async function databaseIdentity(context: ImsgContext): Promise<string> {
  if (context.platform !== "darwin") throw imsgError("unsupported_platform");
  if (!context.databasePath || !isAbsolute(context.databasePath)) throw imsgError("configuration_required");
  try {
    const info = await stat(context.databasePath, { bigint: true });
    if (!info.isFile()) throw imsgError("database_unavailable");
    return createHash("sha256").update(`${info.dev}:${info.ino}:${info.birthtimeNs}`).digest("hex");
  } catch (error) {
    if (error instanceof ProviderRequestError) throw error;
    throw imsgError("database_unavailable");
  }
}

/** Fixed, parameterized lookup queries only. Message decoding remains owned by imsg. */
function readDatabase<T>(context: ImsgContext, read: (db: DatabaseSync) => T): T {
  if (context.platform !== "darwin") throw imsgError("unsupported_platform");
  if (!context.databasePath || !isAbsolute(context.databasePath)) throw imsgError("configuration_required");
  let db: DatabaseSync | undefined;
  try {
    context.signal?.throwIfAborted();
    db = new DatabaseSync(context.databasePath, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000;");
    return read(db);
  } catch (error) {
    if (error instanceof ProviderRequestError) throw error;
    if (context.signal?.aborted) throw imsgError("cancelled");
    throw imsgError("database_unavailable");
  } finally {
    db?.close();
  }
}

export function messageRowId(context: ImsgContext, chatId: number, guid: string): number {
  return readDatabase(context, (db) => {
    const row = db.prepare(`SELECT m.ROWID AS id FROM message m WHERE ${messageScope}`).get(guid, chatId, chatId);
    if (!row) throw new ProviderRequestError(404, "Message was not found in this chat.");
    return z.object({ id: z.number().int().positive() }).parse(row).id;
  });
}

export function messageAttachments(context: ImsgContext, chatId: number, guid: string): AttachmentRow[] {
  return readDatabase(context, (db) =>
    z.array(attachmentRow).parse(
      db
        .prepare(`
    SELECT DISTINCT a.ROWID AS attachmentId, IFNULL(a.filename,'') AS filename,
      IFNULL(a.transfer_name,'') AS transfer_name, IFNULL(a.uti,'') AS uti,
      IFNULL(a.mime_type,'') AS mime_type, IFNULL(a.total_bytes,0) AS total_bytes,
      IFNULL(a.is_sticker,0) AS is_sticker
    FROM message m
    JOIN message_attachment_join j ON j.message_id=m.ROWID JOIN attachment a ON a.ROWID=j.attachment_id
    WHERE ${messageScope} ORDER BY a.ROWID
  `)
        .all(guid, chatId, chatId),
    ),
  );
}

interface ChatDetails {
  name: string;
  participants: string[];
}

/** Resolve chat titles and membership once per page, including members who never sent a message. */
export function chatDetails(context: ImsgContext, chatIds: number[]): Map<number, ChatDetails> {
  const ids = [...new Set(chatIds.filter((id) => id > 0))];
  const chats = new Map<number, ChatDetails>();
  if (!ids.length) return chats;
  return readDatabase(context, (db) => {
    const rows = db
      .prepare(`SELECT DISTINCT c.ROWID AS chatId, c.display_name AS name, h.id AS handle
      FROM chat c LEFT JOIN chat_handle_join j ON j.chat_id=c.ROWID LEFT JOIN handle h ON h.ROWID=j.handle_id
      WHERE c.ROWID IN (${ids.map(() => "?").join(",")}) ORDER BY chatId, handle COLLATE NOCASE, handle`)
      .all(...ids);
    for (const row of rows) {
      const id = Number(row.chatId);
      const chat = chats.get(id) ?? { name: String(row.name ?? ""), participants: [] as string[] };
      if (typeof row.handle === "string" && row.handle.length) chat.participants.push(row.handle);
      chats.set(id, chat);
    }
    return chats;
  });
}

/** Expose source tags for unexplained rows without guessing an event meaning. */
export function messageSourceFields(context: ImsgContext, chatId: number, guid: string): Record<string, unknown> {
  return readDatabase(context, (db) => {
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(message)")
        .all()
        .map((row) => row.name),
    );
    const fields = [
      "item_type",
      "group_action_type",
      "share_status",
      "share_direction",
      "associated_message_type",
      "associated_message_guid",
      "balloon_bundle_id",
      "date_edited",
      "date_retracted",
    ];
    const selected = fields.filter((name) => columns.has(name));
    if (!selected.length) return {};
    const query = db.prepare(
      `SELECT ${selected.map((name) => `m.${name}`).join(",")} FROM message m WHERE ${messageScope}`,
    );
    query.setReadBigInts(true);
    return Object.fromEntries(
      Object.entries(query.get(guid, chatId, chatId) ?? {}).map(([key, value]) => [
        key,
        typeof value === "bigint" ? value.toString() : value,
      ]),
    );
  });
}
