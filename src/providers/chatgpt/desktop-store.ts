import type { HistoryConversation, HistoryMessage } from "./runtime.ts";

import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ProviderRequestError, providerInputError } from "../provider-runtime.ts";

export const desktopDirectory: string = join(homedir(), ".local/share/open-connector/chatgpt-desktop");
const idSchema = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const timeSchema = z.number().finite().nullable().optional();
const listedThread = z.object({ id: idSchema, kind: z.string(), title: z.string(), updatedAt: timeSchema });
const listingSchema = z.object({
  pinnedThreads: z.array(listedThread),
  threads: z.array(listedThread),
  archivedThreads: z.array(listedThread).default([]),
  unavailableSources: z.array(z.unknown()),
});
const pageSchema = z.object({
  thread: z.object({ id: idSchema, kind: z.literal("chatgpt"), title: z.string(), createdAt: timeSchema }),
  page: z.object({ hasMore: z.boolean(), nextCursor: z.string().nullable() }),
  turns: z.array(
    z.object({
      id: idSchema,
      startedAt: timeSchema,
      items: z.array(
        z
          .object({
            id: z.string().min(1),
            type: z.string(),
            text: z.string().optional(),
            content: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()).optional(),
          })
          .passthrough(),
      ),
    }),
  ),
});
const jobSchema = z.object({
  threadId: idSchema,
  version: z.string(),
  cursor: z.string().nullable(),
  baseline: z.boolean(),
});
export interface CaptureJob {
  threadId: string;
  version: string;
  cursor: string | null;
  baseline: boolean;
}
interface ThreadState {
  id: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  observedVersion: string;
  completedVersion: string | null;
  baselineDone: boolean;
  baselineTurn: string | null;
  baselineHashes: Record<string, string>;
  seed: boolean;
  archived: boolean;
  remoteCaptured?: boolean;
  pending: CaptureJob | null;
}
export interface DesktopMessage extends HistoryMessage {
  timestampSource: "turn" | "message";
  possiblyTruncated: boolean;
  nonTextContent: boolean;
}
function sourceDate(seconds: number | null | undefined): string | null {
  return seconds == null ? null : new Date(seconds * 1000).toISOString();
}
function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Private, installation-scoped capture state. No browser credentials or app internals. */
export class DesktopStore {
  private db: DatabaseSync;

  constructor(directory: string = desktopDirectory, writable: boolean = false) {
    const absolute = resolve(directory);
    let component = parse(absolute).root;
    for (const segment of absolute.slice(component.length).split(sep)) {
      component = join(component, segment);
      const part = lstatSync(component, { throwIfNoEntry: false });
      if (part?.isSymbolicLink())
        throw new ProviderRequestError(503, "ChatGPT desktop storage must not traverse symlinks.");
      if (!part && writable) mkdirSync(component, { mode: 0o700 });
    }
    const info = lstatSync(directory, { throwIfNoEntry: false });
    if (!info) throw new ProviderRequestError(503, "ChatGPT desktop capture has not been initialized.");
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || info.mode & 0o077)
      throw new ProviderRequestError(503, "ChatGPT desktop storage must be a private directory owned by this user.");
    const path = join(directory, "history.sqlite");
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.isSymbolicLink()))
      throw new ProviderRequestError(503, "ChatGPT desktop database must be a regular local file.");
    if (!writable && !file) throw new ProviderRequestError(503, "ChatGPT desktop capture is not ready.");
    this.db = new DatabaseSync(path, { readOnly: !writable });
    this.db.exec("PRAGMA busy_timeout=5000;");
    if (writable) {
      chmodSync(path, 0o600);
      this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, state TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS messages (thread_id TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(thread_id,id));`);
      // Existing rows form revision zero. Remember only insertions and replaced bodies for outstanding cursors.
      this.db.exec(`CREATE TABLE IF NOT EXISTS message_changes (
          revision INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, id TEXT NOT NULL, previous_body TEXT
        );
        CREATE INDEX IF NOT EXISTS message_changes_lookup ON message_changes(thread_id,id,revision);
        CREATE TRIGGER IF NOT EXISTS message_inserted AFTER INSERT ON messages BEGIN
          INSERT INTO message_changes(thread_id,id) VALUES (NEW.thread_id,NEW.id);
        END;
        CREATE TRIGGER IF NOT EXISTS message_edited AFTER UPDATE OF body ON messages WHEN OLD.body <> NEW.body BEGIN
          INSERT INTO message_changes(thread_id,id,previous_body) VALUES (OLD.thread_id,OLD.id,OLD.body);
        END;`);
    } else this.db.exec("PRAGMA query_only=ON;");
  }

  close(): void {
    this.db.close();
  }
  /** Bind authenticated remote identity without changing the existing collector identity or start date. */
  bindRemote(accountId: string, now: number = Date.now()): void {
    this.transaction(() => {
      if (this.meta("remoteAccountHash")) this.verifyRemote(accountId);
      else this.setMeta("remoteAccountHash", fingerprint(accountId));
      if (!this.meta("startedAt")) this.setMeta("startedAt", String(now));
      if (!this.meta("accountId")) this.setMeta("accountId", `chatgpt-desktop:${randomUUID()}`);
      this.setMeta("transport", "desktop-session-http");
    });
  }
  verifyRemote(accountId: string): void {
    if (this.meta("remoteAccountHash") !== fingerprint(accountId))
      throw new ProviderRequestError(
        409,
        "ChatGPT desktop account differs from this connection. Captured records are unchanged.",
      );
  }
  captureStart(): number {
    const value = this.meta("startedAt");
    if (!value) throw new ProviderRequestError(503, "ChatGPT capture has not been initialized.");
    return Number(value);
  }
  listed(): void {
    this.setMeta("lastListedAt", new Date().toISOString());
  }
  /** Commit complete message snapshots atomically; never infer deletion from a missing node. */
  captureRemote(conversation: HistoryConversation, messages: HistoryMessage[], accountId: string): void {
    this.bindRemote(accountId);
    this.transaction(() => {
      const now = new Date().toISOString(),
        since = this.captureStart();
      const previous = this.load(conversation.id);
      const state: ThreadState = previous ?? {
        ...conversation,
        observedVersion: "",
        completedVersion: null,
        baselineDone: true,
        baselineTurn: null,
        baselineHashes: {},
        seed: false,
        pending: null,
      };
      state.title = conversation.title;
      state.createdAt = conversation.createdAt ?? state.createdAt;
      state.archived = conversation.archived;
      state.updatedAt = conversation.updatedAt;
      state.remoteCaptured = true;
      this.save(state);
      const retained = new Map(this.messages(conversation.id).map((message) => [message.id, message]));
      const writeMessage = this.db.prepare(
        "INSERT INTO messages VALUES(?,?,?) ON CONFLICT(thread_id,id) DO UPDATE SET body=excluded.body WHERE messages.body <> excluded.body",
      );
      for (const message of messages) {
        if (message.role !== "user" && message.role !== "assistant") continue;
        const saved = retained.get(message.id);
        const recent = [message.createdAt, message.updatedAt].some((date) => date && Date.parse(date) >= since);
        if (!saved && !recent) {
          if (!message.createdAt && !message.updatedAt) this.setMeta("missingSourceDatesAt", now);
          continue;
        }
        const record: DesktopMessage = {
          ...message,
          createdAt: message.createdAt ?? saved?.createdAt ?? null,
          updatedAt: message.updatedAt ?? saved?.updatedAt ?? null,
          timestampSource: message.createdAt ? "message" : (saved?.timestampSource ?? "message"),
          possiblyTruncated: false,
          nonTextContent: message.attachments.length > 0,
        };
        writeMessage.run(conversation.id, message.id, JSON.stringify(record));
      }
      this.setMeta("lastCapturedAt", now);
    });
  }
  private meta(key: string): string | null {
    return (
      z
        .object({ value: z.string() })
        .nullable()
        .parse(this.db.prepare("SELECT value FROM meta WHERE key=?").get(key) ?? null)?.value ?? null
    );
  }
  private setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }
  private load(id: string): ThreadState | null {
    const row = this.db.prepare("SELECT state FROM threads WHERE id=?").get(id);
    return row ? JSON.parse(z.object({ state: z.string() }).parse(row).state) : null;
  }
  private save(state: ThreadState): void {
    this.db
      .prepare("INSERT INTO threads VALUES(?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state")
      .run(state.id, JSON.stringify(state));
  }
  private transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Baseline existing chats once; capture one latest-turn sample to verify delivery. */
  plan(input: unknown, now: number = Date.now()): { jobs: CaptureJob[]; status: object } {
    const listing = listingSchema.parse(input);
    if (listing.unavailableSources.length)
      throw new ProviderRequestError(503, "Desktop history listing is incomplete; capture checkpoint unchanged.");
    const chats = [
      ...new Map(
        [...listing.pinnedThreads, ...listing.threads, ...listing.archivedThreads]
          .filter((t) => t.kind === "chatgpt")
          .map((t) => [t.id, t]),
      ).values(),
    ];
    const archivedIds = new Set(listing.archivedThreads.map((t) => t.id));
    return this.transaction(() => {
      const first = !this.meta("startedAt");
      if (first) {
        this.setMeta("startedAt", String(now));
        this.setMeta("accountId", `chatgpt-desktop:${randomUUID()}`);
      }
      const newest = [...chats].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]?.id;
      const previous: string[] = JSON.parse(this.meta("recentIds") ?? "[]");
      const recent = listing.threads.map((t) => t.id);
      if (previous.length && recent.length === 50 && !recent.some((id) => previous.includes(id)))
        this.setMeta("discoveryGapAt", new Date(now).toISOString());
      for (const chat of chats) {
        let state = this.load(chat.id);
        const version = fingerprint([chat.updatedAt, chat.title]);
        if (!state)
          state = {
            id: chat.id,
            title: chat.title,
            createdAt: null,
            updatedAt: null,
            observedVersion: version,
            completedVersion: null,
            baselineDone: !first,
            baselineTurn: null,
            baselineHashes: {},
            seed: first && chat.id === newest,
            archived: archivedIds.has(chat.id),
            pending: null,
          };
        const titleChanged = state.title !== chat.title || !!state.archived !== archivedIds.has(chat.id);
        state.title = chat.title;
        state.archived = archivedIds.has(chat.id);
        state.observedVersion = version;
        if (titleChanged) state.updatedAt = new Date(now).toISOString();
        if (!state.pending && (!state.baselineDone || state.completedVersion !== version || chat.id === newest))
          state.pending = { threadId: chat.id, version, cursor: null, baseline: !state.baselineDone };
        this.save(state);
      }
      this.setMeta("recentIds", JSON.stringify(recent));
      const previousArchived: string[] = JSON.parse(this.meta("recentArchivedIds") ?? "[]");
      if (
        previousArchived.length &&
        archivedIds.size === 50 &&
        ![...archivedIds].some((id) => previousArchived.includes(id))
      )
        this.setMeta("discoveryGapAt", new Date(now).toISOString());
      this.setMeta("recentArchivedIds", JSON.stringify([...archivedIds]));
      this.setMeta("lastListedAt", new Date(now).toISOString());
      const jobs = this.db
        .prepare("SELECT state FROM threads ORDER BY id")
        .all()
        .map((row) => JSON.parse(z.object({ state: z.string() }).parse(row).state) as ThreadState)
        .flatMap((state) => (state.pending ? [state.pending] : []));
      return { jobs, status: this.status() };
    });
  }

  /** Commit original tool output and its cursor together; replay updates the same IDs. */
  accept(
    jobInput: unknown,
    pageInput: unknown,
    now: number = Date.now(),
  ): { next: CaptureJob | null; changed: number; status: object } {
    const job = jobSchema.parse(jobInput),
      page = pageSchema.parse(pageInput);
    if (
      page.thread.id !== job.threadId ||
      (page.page.hasMore && (!page.page.nextCursor || page.page.nextCursor === job.cursor))
    )
      throw providerInputError("Desktop history page identity or cursor is invalid.");
    return this.transaction(() => {
      const state = this.load(job.threadId);
      if (!state?.pending || JSON.stringify(state.pending) !== JSON.stringify(job))
        throw providerInputError("Desktop capture job is stale; request the current plan.");
      const since = Number(this.meta("startedAt"));
      state.createdAt = sourceDate(page.thread.createdAt) ?? state.createdAt;
      let changed = 0,
        reachedBaseline = false;
      for (const turn of page.turns) {
        const afterStart = turn.startedAt != null && turn.startedAt * 1000 >= since;
        if (!afterStart) reachedBaseline = true;
        if (turn.startedAt == null) this.setMeta("missingSourceDatesAt", new Date(now).toISOString());
        const establishBaseline = !afterStart && state.baselineTurn === null;
        if (establishBaseline) state.baselineTurn = turn.id;
        for (const item of turn.items) {
          if (item.type !== "userMessage" && item.type !== "agentMessage") continue;
          const parts =
            item.type === "userMessage"
              ? (item.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "")
              : [item.text ?? ""];
          const text = parts.join("\n"),
            hash = fingerprint(parts);
          const existing = this.db
            .prepare("SELECT body FROM messages WHERE thread_id=? AND id=?")
            .get(state.id, item.id);
          const previous: DesktopMessage | null = existing
            ? JSON.parse(z.object({ body: z.string() }).parse(existing).body)
            : null;
          const baselineChanged =
            !establishBaseline && turn.id === state.baselineTurn && state.baselineHashes[item.id] !== hash;
          const capture =
            (job.baseline && state.seed) || afterStart || !!existing || (!job.baseline && baselineChanged);
          if (job.baseline || establishBaseline) {
            state.baselineTurn = turn.id;
            state.baselineHashes[item.id] = hash;
          }
          if (!capture) continue;
          const message: DesktopMessage = {
            id: item.id,
            conversationId: state.id,
            role: item.type === "userMessage" ? "user" : "assistant",
            text,
            createdAt: sourceDate(turn.startedAt) ?? previous?.createdAt ?? null,
            updatedAt: null,
            parentId: null,
            active: true,
            attachments: [],
            timestampSource: "turn",
            possiblyTruncated: parts.some((p) => p.length >= 20_000),
            nonTextContent: (item.content ?? []).some((c) => c.type !== "text"),
          };
          const body = JSON.stringify(message);
          if (!existing || existing.body !== body) {
            this.db
              .prepare("INSERT INTO messages VALUES(?,?,?) ON CONFLICT(thread_id,id) DO UPDATE SET body=excluded.body")
              .run(state.id, item.id, body);
            changed++;
          }
        }
      }
      if (changed) state.updatedAt = new Date(now).toISOString();
      const more = !job.baseline && page.page.hasMore && !reachedBaseline;
      state.pending = more ? { ...job, cursor: page.page.nextCursor } : null;
      if (!more) {
        state.completedVersion = job.version;
        state.baselineDone = true;
      }
      this.save(state);
      this.setMeta("lastCapturedAt", new Date(now).toISOString());
      return { next: state.pending, changed, status: this.status() };
    });
  }

  profile(): { accountId: string; displayName: string } {
    const accountId = this.meta("accountId");
    if (!accountId || (!this.meta("lastCapturedAt") && !this.meta("remoteAccountHash")))
      throw new ProviderRequestError(503, "ChatGPT desktop capture has not completed its first read.");
    return { accountId, displayName: "ChatGPT desktop history" };
  }
  conversations(): {
    id: string;
    title: string;
    createdAt: string | null;
    updatedAt: string | null;
    archived: boolean;
  }[] {
    return this.db
      .prepare("SELECT DISTINCT t.state FROM threads t JOIN messages m ON m.thread_id=t.id ORDER BY t.id")
      .all()
      .map((row) => {
        const state: ThreadState = JSON.parse(z.object({ state: z.string() }).parse(row).state);
        return {
          id: state.id,
          title: state.title,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          archived: !!state.archived,
        };
      });
  }
  messages(id: string): DesktopMessage[] {
    idSchema.parse(id);
    return this.db
      .prepare("SELECT body FROM messages WHERE thread_id=? ORDER BY id")
      .all(id)
      .map((row) => JSON.parse(z.object({ body: z.string() }).parse(row).body));
  }
  /** Match the listing timestamp and obtain its revision in the same SQLite read. */
  capturedRevisionAt(id: string, sourceUpdatedAt: string): number | undefined {
    // Before remoteCaptured was recorded, only a complete remote read could save message-level timestamp provenance.
    const row = this.db
      .prepare(`
      SELECT (SELECT COALESCE(MAX(revision),0) FROM message_changes) AS revision
      FROM threads t WHERE t.id=? AND json_extract(t.state,'$.updatedAt')=? AND (
        json_extract(t.state,'$.remoteCaptured')=1 OR EXISTS (
          SELECT 1 FROM messages m WHERE m.thread_id=t.id AND json_extract(m.body,'$.timestampSource')='message'
        )
      )`)
      .get(id, sourceUpdatedAt);
    return row ? Number(row.revision) : undefined;
  }
  messagePage(
    id: string,
    limit: number,
    cursor?: string,
    capturedRevision?: number,
  ): { messages: DesktopMessage[]; nextCursor: string | null } {
    if (!idSchema.safeParse(id).success) throw providerInputError("Invalid ChatGPT conversation ID.");
    if (!this.load(id)) throw providerInputError("No saved ChatGPT message page for this conversation.");
    const latest = Number(
      this.db.prepare("SELECT COALESCE(MAX(revision),0) AS revision FROM message_changes").get()!.revision,
    );
    let revision = capturedRevision ?? latest,
      after = cursor ?? "";
    // Pre-upgrade checkpoints contain just the last message ID. Pin their remaining pages on first use.
    if (cursor?.startsWith("page:")) {
      const parts = /^page:([a-zA-Z0-9_-]+):(\d+):([\s\S]+)$/.exec(cursor);
      if (!parts || parts[1] !== id || !Number.isSafeInteger(Number(parts[2])) || Number(parts[2]) > latest)
        throw providerInputError("Invalid ChatGPT message cursor for this conversation.");
      revision = Number(parts[2]);
      after = parts[3]!;
    }
    // The earliest change after the cursor tells us what the row was when page one was read.
    // A NULL previous body is an insertion after that snapshot.
    const rows = this.db
      .prepare(`
      SELECT COALESCE(change.previous_body, m.body) AS body FROM messages m
      LEFT JOIN message_changes change ON change.revision = (
        SELECT MIN(revision) FROM message_changes WHERE thread_id=m.thread_id AND id=m.id AND revision>?
      )
      WHERE m.thread_id=? AND m.id>? AND (change.revision IS NULL OR change.previous_body IS NOT NULL)
      ORDER BY m.id LIMIT ?`)
      .all(revision, id, after, limit + 1);
    const messages: DesktopMessage[] = rows.slice(0, limit).map((row) => JSON.parse(z.string().parse(row.body)));
    return { messages, nextCursor: rows.length > limit ? `page:${id}:${revision}:${messages[limit - 1]!.id}` : null };
  }
  status(): object {
    return {
      startedAt: this.meta("startedAt") ? new Date(Number(this.meta("startedAt"))).toISOString() : null,
      lastListedAt: this.meta("lastListedAt"),
      lastCapturedAt: this.meta("lastCapturedAt"),
      conversations: this.db.prepare("SELECT COUNT(DISTINCT thread_id) n FROM messages").get()?.n,
      messages: this.db.prepare("SELECT COUNT(*) n FROM messages").get()?.n,
      pending: this.db.prepare("SELECT COUNT(*) n FROM threads WHERE json_type(state,'$.pending')='object'").get()?.n,
      possiblyTruncated: this.db
        .prepare("SELECT COUNT(*) n FROM messages WHERE json_extract(body,'$.possiblyTruncated')=1")
        .get()?.n,
      discoveryGapAt: this.meta("discoveryGapAt"),
      missingSourceDatesAt: this.meta("missingSourceDatesAt"),
      historicalBackfill: false,
      transport: this.meta("transport") ?? "desktop-tools",
    };
  }
}
