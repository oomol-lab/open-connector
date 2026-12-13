import type { WhatsappMedia, WhatsappMessage } from "./messages.ts";
import type { Chat, Contact, WAMessage, WAMessageKey, WAMessageUpdate } from "@whiskeysockets/baileys";

import { normalizeMessageContent, proto } from "@whiskeysockets/baileys";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { providerInputError } from "../provider-runtime.ts";
import { decryptMessageEdit } from "./edits.ts";
import { normalizeMessage } from "./messages.ts";

interface MessageRow {
  sequence: number;
  chat_id: string;
  message_id: string;
  from_me: number;
  timestamp: number;
  summary: string;
  payload: Uint8Array | null;
}

export interface HistoryAnchor {
  chatId: string;
  messageId: string;
  fromMe: boolean;
  timestamp: number;
}

export interface HistoryRequest extends HistoryAnchor {
  requestId: string;
  requestedAt: number;
}

export interface WhatsappChat {
  id: string;
  name: string;
  unreadCount: number;
  conversationTimestamp: number | null;
  messageCount: number;
  earliestTimestamp: number | null;
  latestTimestamp: number | null;
  mediaNotDownloaded: number;
  retainedImportCount: number;
  historyState: string;
  historyRequestedAt: number | null;
  historyError: string | null;
}

const cursorSchema = z.object({
  account: z.string(),
  chatId: z.string(),
  timestamp: z.number().int().nonnegative(),
  id: z.string(),
  fromMe: z.number().int().min(0).max(1),
});

/** Account-scoped, durable WhatsApp records. Authentication remains in its existing separate store. */
export class WhatsappStore {
  private readonly db: DatabaseSync;
  private readonly ownJids: string[];
  readonly account: string;

  constructor(path: string, account: string, ownLid?: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.account = account;
    this.ownJids = ownLid ? [account, ownLid] : [account];
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS chats (
        account TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
        unread_count INTEGER NOT NULL DEFAULT 0, timestamp INTEGER,
        is_chat INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(account,id)
      );
      CREATE TABLE IF NOT EXISTS messages (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL, chat_id TEXT NOT NULL, message_id TEXT NOT NULL,
        from_me INTEGER NOT NULL, timestamp INTEGER NOT NULL, summary TEXT NOT NULL, payload BLOB,
        UNIQUE(account,chat_id,message_id,from_me)
      );
      CREATE INDEX IF NOT EXISTS messages_history ON messages(account,chat_id,timestamp,message_id,from_me);
      CREATE INDEX IF NOT EXISTS messages_changes ON messages(account,sequence);
      CREATE TABLE IF NOT EXISTS history_requests (
        account TEXT NOT NULL, chat_id TEXT NOT NULL, message_id TEXT NOT NULL,
        from_me INTEGER NOT NULL, timestamp INTEGER NOT NULL, request_id TEXT NOT NULL,
        requested_at INTEGER NOT NULL, state TEXT NOT NULL, error TEXT,
        PRIMARY KEY(account,chat_id)
      );
    `);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('chats') WHERE name='is_chat'").get()) {
      // Older stores mixed address-book entries and chats. Keep every label and
      // hide only direct contacts with no evidence of a conversation.
      try {
        this.db.exec(`
          BEGIN IMMEDIATE;
          ALTER TABLE chats ADD COLUMN is_chat INTEGER NOT NULL DEFAULT 1;
          UPDATE chats SET is_chat=0
          WHERE (id LIKE '%@s.whatsapp.net' OR id LIKE '%@lid')
            AND unread_count=0 AND COALESCE(timestamp,0)=0
            AND NOT EXISTS (SELECT 1 FROM messages WHERE account=chats.account AND chat_id=chats.id)
            AND NOT EXISTS (SELECT 1 FROM history_requests WHERE account=chats.account AND chat_id=chats.id);
          COMMIT;
        `);
      } catch (error) {
        this.db.close();
        throw error;
      }
    }
    // Enrich retained projections from their original payloads once. The normal
    // change cursor publishes the updated summaries to consumers.
    const missingMetadata = this.db
      .prepare(
        `SELECT * FROM messages WHERE account=? AND payload IS NOT NULL AND (
          (json_extract(summary,'$.media') IS NOT NULL AND json_extract(summary,'$.media.sha256') IS NULL)
          OR (json_extract(summary,'$.type')='protocolMessage' AND json_extract(summary,'$.protocolType') IS NULL)
          OR (json_extract(summary,'$.type')='reactionMessage' AND json_extract(summary,'$.reactionTargetMessageId') IS NULL)
          OR (json_extract(summary,'$.type') IN ('pollCreationMessage','pollCreationMessageV2','pollCreationMessageV3','pollCreationMessageV5')
              AND json_extract(summary,'$.text')=''))`,
      )
      .all(account) as unknown as MessageRow[];
    for (const row of missingMetadata) {
      const payload = this.getPayload({ remoteJid: row.chat_id, id: row.message_id, fromMe: Boolean(row.from_me) });
      if (payload) this.saveMessages([payload]);
    }
  }

  close(): void {
    this.db.close();
  }

  updateGroupTitles(groups: Array<{ id: string; name: string }>): void {
    const update = this.db.prepare("UPDATE chats SET name=? WHERE account=? AND id=? AND name<>?");
    for (const { id, name } of groups) update.run(name, this.account, id, name);
  }

  contactLabels(): Map<string, string> {
    const rows = this.db
      .prepare("SELECT id,name FROM chats WHERE account=? AND name<>id AND name<>''")
      .all(this.account);
    return new Map(rows.map((r) => [String(r.id), String(r.name)]));
  }

  senderLabels(): Array<{ id: string; name: string | null }> {
    const rows = this.db
      .prepare(`SELECT DISTINCT json_extract(summary,'$.sender') AS sender,
      json_extract(summary,'$.senderName') AS name FROM messages WHERE account=? AND from_me=0
      AND json_extract(summary,'$.sender') IS NOT NULL`)
      .all(this.account);
    return rows.map((r) => ({ id: String(r.sender), name: typeof r.name === "string" ? r.name : null }));
  }

  saveChats(chats: Array<Partial<Chat>>): void {
    const statement = this.db.prepare(`INSERT INTO chats(account,id,name,unread_count,timestamp) VALUES(?,?,?,?,?)
      ON CONFLICT(account,id) DO UPDATE SET is_chat=1, name=COALESCE(NULLIF(excluded.name,excluded.id),chats.name),
      unread_count=COALESCE(?,chats.unread_count),timestamp=MAX(COALESCE(chats.timestamp,0),COALESCE(excluded.timestamp,0))`);
    for (const chat of chats) {
      if (!chat.id || chat.id === "status@broadcast") continue;
      statement.run(
        this.account,
        chat.id,
        chat.name || chat.id,
        chat.unreadCount ?? 0,
        chat.conversationTimestamp == null ? null : Number(chat.conversationTimestamp),
        chat.unreadCount ?? null,
      );
    }
  }

  saveContacts(contacts: Array<Partial<Contact>>): void {
    const statement = this.db.prepare(`INSERT INTO chats(account,id,name,is_chat) VALUES(?,?,?,0)
      ON CONFLICT(account,id) DO UPDATE SET name=excluded.name WHERE chats.name<>excluded.name`);
    for (const contact of contacts) {
      const name = contact.name || contact.notify;
      if (!contact.id || contact.id === "status@broadcast" || !name || name === contact.id) continue;
      statement.run(this.account, contact.id, name);
    }
  }

  saveMessages(messages: WAMessage[]): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const message of messages) {
        if (!message.key.remoteJid || !message.key.id || message.key.remoteJid === "status@broadcast") continue;
        const previous = !message.message ? this.getPayload(message.key) : undefined;
        const combined = previous ? { ...previous, ...message, message: previous.message } : message;
        const normalized = normalizeMessage(combined);
        const saved = this.row(normalized.chatId, normalized.id, normalized.fromMe);
        const retained: WhatsappMessage | undefined = saved ? JSON.parse(saved.summary) : undefined;
        // Recovered phone payloads can differ from retained timestamps by seconds.
        // Keep the first known sent date stable; the original protobuf is preserved separately.
        normalized.timestamp = retained?.timestamp ?? normalized.timestamp;
        const oldMedia = retained?.media;
        if (
          oldMedia?.status === "downloaded" &&
          normalized.media?.sha256 &&
          normalized.media.sha256 === oldMedia.sha256
        )
          normalized.media = { ...normalized.media, ...oldMedia };
        this.save(normalized, proto.WebMessageInfo.encode(combined).finish());
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    // Persist the complete batch first so an edit can find its original even
    // when history delivers the two records in reverse order.
    for (const message of messages) {
      const update = decryptMessageEdit(message, (key) => this.getPayload(key), this.ownJids);
      if (update) this.applyUpdates([update]);
    }
  }

  /** Preserve previously captured projections without pretending they contain a full source payload. */
  importRetained(messages: WhatsappMessage[]): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const message of messages) {
        if (this.row(message.chatId, message.id, message.fromMe)) continue;
        this.save({ ...message, provenance: "retained_import" }, null);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private save(message: WhatsappMessage, payload: Uint8Array | null): void {
    const previous = this.row(message.chatId, message.id, message.fromMe);
    if (previous && JSON.parse(previous.summary).deleted) message.deleted = true;
    const summary = JSON.stringify(message);
    if (
      previous?.summary === summary &&
      (payload === null ? previous.payload === null : previous.payload && Buffer.from(previous.payload).equals(payload))
    )
      return;
    this.saveChats([{ id: message.chatId, conversationTimestamp: message.timestamp }]);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO messages(account,chat_id,message_id,from_me,timestamp,summary,payload) VALUES(?,?,?,?,?,?,?)`,
      )
      .run(this.account, message.chatId, message.id, Number(message.fromMe), message.timestamp ?? 0, summary, payload);
  }

  private row(chatId: string, messageId: string, fromMe: boolean): MessageRow | undefined {
    return this.db
      .prepare("SELECT * FROM messages WHERE account=? AND chat_id=? AND message_id=? AND from_me=?")
      .get(this.account, chatId, messageId, Number(fromMe)) as unknown as MessageRow | undefined;
  }

  getMessage(chatId: string, messageId: string, fromMe?: boolean): WhatsappMessage | null {
    const rows = this.db
      .prepare(
        "SELECT summary FROM messages WHERE account=? AND chat_id=? AND message_id=? AND (? IS NULL OR from_me=?)",
      )
      .all(this.account, chatId, messageId, fromMe === undefined ? null : Number(fromMe), Number(fromMe ?? false));
    if (rows.length > 1) throw providerInputError("Specify fromMe to distinguish these message IDs.");
    return rows[0] ? JSON.parse(String(rows[0].summary)) : null;
  }

  getPayload(key: WAMessageKey): WAMessage | undefined {
    if (!key.remoteJid || !key.id) return undefined;
    const payload = this.row(key.remoteJid, key.id, key.fromMe === true)?.payload;
    if (!payload) return undefined;
    const message = proto.WebMessageInfo.decode(payload);
    if (!message.key) throw new Error("Stored WhatsApp message is missing its key.");
    return { ...message, key: message.key };
  }

  updateMedia(key: WAMessageKey, patch: Partial<WhatsappMedia>): void {
    if (!key.remoteJid || !key.id) return;
    const row = this.row(key.remoteJid, key.id, key.fromMe === true);
    if (!row) return;
    const message: WhatsappMessage = JSON.parse(row.summary);
    if (!message.media) return;
    message.media = { ...message.media, ...patch };
    this.save(message, row.payload);
  }

  applyUpdates(updates: WAMessageUpdate[]): void {
    for (const { key, update } of updates) {
      const previous = this.getPayload(key);
      if (!previous) continue;
      if (update.message === null) {
        this.markDeleted([key]);
        continue;
      }
      const updated = { ...previous, ...update, key: previous.key };
      if (update.message?.editedMessage) {
        updated.message = {
          ...update.message,
          messageContextInfo:
            previous.message?.messageContextInfo ?? normalizeMessageContent(previous.message)?.messageContextInfo,
        };
      }
      this.saveMessages([updated]);
    }
  }

  markDeleted(keys: WAMessageKey[]): void {
    for (const key of keys) {
      if (!key.remoteJid || !key.id) continue;
      const previous = this.row(key.remoteJid, key.id, key.fromMe === true);
      if (previous) this.save({ ...JSON.parse(previous.summary), deleted: true }, previous.payload);
    }
  }

  markChatDeleted(chatId: string): void {
    const rows = this.db
      .prepare("SELECT message_id,from_me FROM messages WHERE account=? AND chat_id=?")
      .all(this.account, chatId);
    this.markDeleted(
      rows.map((row) => ({ remoteJid: chatId, id: String(row.message_id), fromMe: Boolean(row.from_me) })),
    );
  }

  listMessages(
    chatId: string,
    limit: number,
    cursor?: string,
  ): { chatId: string; messages: WhatsappMessage[]; nextCursor: string | null } {
    let before: z.infer<typeof cursorSchema> | undefined;
    if (cursor) {
      try {
        before = cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
      } catch {
        throw providerInputError("Invalid WhatsApp message cursor.");
      }
      if (before.account !== this.account || before.chatId !== chatId)
        throw providerInputError("The cursor belongs to another account or chat.");
    }
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE account=? AND chat_id=?
      ${before ? "AND (timestamp,message_id,from_me)<(?,?,?)" : ""}
      ORDER BY timestamp DESC,message_id DESC,from_me DESC LIMIT ?`)
      .all(
        ...(before
          ? [this.account, chatId, before.timestamp, before.id, before.fromMe, limit + 1]
          : [this.account, chatId, limit + 1]),
      ) as unknown as MessageRow[];
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      more && last
        ? Buffer.from(
            JSON.stringify({
              account: this.account,
              chatId,
              timestamp: last.timestamp,
              id: last.message_id,
              fromMe: last.from_me,
            }),
          ).toString("base64url")
        : null;
    return { chatId, messages: page.map((row) => JSON.parse(row.summary)), nextCursor };
  }

  /** A monotonic cursor discovers new historical messages as well as edits; it has no time-window cutoff. */
  listChanges(after: number, limit: number): { messages: WhatsappMessage[]; nextAfter: number; hasMore: boolean } {
    const rows = this.db
      .prepare(
        "SELECT m.sequence,m.summary,c.name FROM messages m JOIN chats c ON c.account=m.account AND c.id=m.chat_id WHERE m.account=? AND m.sequence>? ORDER BY m.sequence LIMIT ?",
      )
      .all(this.account, after, limit + 1);
    const page = rows.slice(0, limit);
    return {
      messages: page.map((row) => ({ ...JSON.parse(String(row.summary)), chatName: String(row.name) })),
      nextAfter: Number(page.at(-1)?.sequence ?? after),
      hasMore: rows.length > limit,
    };
  }

  listChats(limit: number, cursor = ""): { chats: WhatsappChat[]; nextCursor: string | null } {
    const rows = this.db
      .prepare(`SELECT c.id,c.name,c.unread_count,c.timestamp,h.state,h.requested_at,h.error,
      COUNT(m.sequence) AS message_count,MIN(NULLIF(m.timestamp,0)) AS earliest,MAX(NULLIF(m.timestamp,0)) AS latest,
      COALESCE(SUM(json_extract(m.summary,'$.media.status')!='downloaded'),0) AS media,
      COALESCE(SUM(json_extract(m.summary,'$.provenance')='retained_import'),0) AS imported
      FROM chats c LEFT JOIN messages m ON m.account=c.account AND m.chat_id=c.id
      LEFT JOIN history_requests h ON h.account=c.account AND h.chat_id=c.id
      WHERE c.account=? AND c.is_chat=1 AND c.id>? GROUP BY c.id ORDER BY c.id LIMIT ?`)
      .all(this.account, cursor, limit + 1);
    const page = rows.slice(0, limit);
    return {
      chats: page.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        unreadCount: Number(row.unread_count),
        conversationTimestamp: row.timestamp == null ? null : Number(row.timestamp),
        messageCount: Number(row.message_count),
        earliestTimestamp: row.earliest == null ? null : Number(row.earliest),
        latestTimestamp: row.latest == null ? null : Number(row.latest),
        mediaNotDownloaded: Number(row.media),
        retainedImportCount: Number(row.imported),
        historyState: row.state ? String(row.state) : Number(row.message_count) ? "not_requested" : "no_anchor",
        historyRequestedAt: row.requested_at == null ? null : Number(row.requested_at),
        historyError: row.error == null ? null : String(row.error),
      })),
      nextCursor: rows.length > limit ? String(page.at(-1)!.id) : null,
    };
  }

  counts(): { chatCount: number; messageCount: number; historyStates: Record<string, number> } {
    const chats = this.db
      .prepare("SELECT COUNT(*) AS count FROM chats WHERE account=? AND is_chat=1")
      .get(this.account)!;
    const messages = this.db.prepare("SELECT COUNT(*) AS count FROM messages WHERE account=?").get(this.account)!;
    const states = this.db
      .prepare("SELECT state,COUNT(*) AS count FROM history_requests WHERE account=? GROUP BY state")
      .all(this.account);
    return {
      chatCount: Number(chats.count),
      messageCount: Number(messages.count),
      historyStates: Object.fromEntries(states.map((row) => [String(row.state), Number(row.count)])),
    };
  }

  oldest(chatId: string): HistoryAnchor | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM messages WHERE account=? AND chat_id=? AND timestamp>0 ORDER BY timestamp,message_id,from_me LIMIT 1",
      )
      .get(this.account, chatId) as unknown as MessageRow | undefined;
    return row
      ? { chatId, messageId: row.message_id, fromMe: Boolean(row.from_me), timestamp: row.timestamp }
      : undefined;
  }

  pendingHistory(): HistoryRequest | undefined {
    const row = this.db
      .prepare("SELECT * FROM history_requests WHERE account=? AND state='pending' ORDER BY requested_at LIMIT 1")
      .get(this.account);
    return row
      ? {
          chatId: String(row.chat_id),
          messageId: String(row.message_id),
          fromMe: Boolean(row.from_me),
          timestamp: Number(row.timestamp),
          requestId: String(row.request_id),
          requestedAt: Number(row.requested_at),
        }
      : undefined;
  }

  startHistory(request: HistoryRequest): void {
    this.db
      .prepare("INSERT OR REPLACE INTO history_requests VALUES(?,?,?,?,?,?,?,'pending',NULL)")
      .run(
        this.account,
        request.chatId,
        request.messageId,
        Number(request.fromMe),
        request.timestamp,
        request.requestId,
        request.requestedAt,
      );
  }

  finishHistory(requestId: string, state: string, error: string | null = null): void {
    this.db
      .prepare("UPDATE history_requests SET state=?,error=? WHERE account=? AND request_id=? AND state='pending'")
      .run(state, error, this.account, requestId);
  }

  receiveHistory(requestId: string | null | undefined, chatIds: string[]): void {
    const pending = this.pendingHistory();
    if (!pending || (requestId ? requestId !== pending.requestId : !chatIds.includes(pending.chatId))) return;
    const oldest = this.oldest(pending.chatId);
    const progressed =
      oldest &&
      (oldest.timestamp < pending.timestamp ||
        (oldest.timestamp === pending.timestamp &&
          (oldest.messageId < pending.messageId ||
            (oldest.messageId === pending.messageId && !oldest.fromMe && pending.fromMe))));
    this.finishHistory(pending.requestId, progressed ? "received" : "no_progress");
  }
}
