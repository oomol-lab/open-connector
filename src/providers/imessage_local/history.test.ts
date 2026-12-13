import type { ImsgContext } from "./process.ts";

import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { imessageLocalHandlers as actions } from "./runtime.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture(): Promise<{ context: ImsgContext; db: string; root: string; files: File[] }> {
  const root = await mkdtemp(join(tmpdir(), "imessage-history-test-"));
  directories.push(root);
  const db = join(root, "chat.db");
  await mkdir(join(root, "Attachments"));
  await writeFile(join(root, "Attachments", "file.bin"), new Uint8Array([0, 255, 128, 1]));
  const sqlite = new DatabaseSync(db);
  sqlite.exec(`
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT, service_name TEXT, guid TEXT, account_id TEXT, account_login TEXT, last_addressed_handle TEXT);
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, handle_id INTEGER, text TEXT, date INTEGER, is_from_me INTEGER, service TEXT, guid TEXT, associated_message_guid TEXT, associated_message_type INTEGER, date_edited INTEGER DEFAULT 0, date_retracted INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, group_action_type INTEGER DEFAULT 0);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, transfer_name TEXT, uti TEXT, mime_type TEXT, total_bytes INTEGER, is_sticker INTEGER);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO chat(ROWID,chat_identifier,display_name,service_name) VALUES(1,'fixture@example.invalid','Synthetic','iMessage'),(2,'other@example.invalid','Other','iMessage');
    INSERT INTO handle VALUES(1,'fixture@example.invalid'),(2,'silent@example.invalid'),(3,'other@example.invalid');
    INSERT INTO chat_handle_join VALUES(1,1),(1,2),(2,3);
    INSERT INTO message(ROWID,handle_id,text,date,is_from_me,service,guid,associated_message_guid,associated_message_type) VALUES
      (1,1,'First',789004800000000000,0,'iMessage','first',NULL,0),
      (2,1,'Second',789004800000000000,0,'iMessage','second',NULL,0),
      (3,1,'Liked First',789004801000000000,0,'iMessage','reaction','p:0/first',2001),
      (4,1,'Removed like',789004802000000000,0,'iMessage','remove','p:0/first',3001);
    INSERT INTO chat_message_join VALUES(1,1),(1,2),(1,3),(1,4);
    INSERT INTO message_attachment_join VALUES(1,1);
  `);
  sqlite
    .prepare("INSERT INTO attachment VALUES(1,?,'original.bin','public.data','application/octet-stream',4,0)")
    .run(join(root, "Attachments", "file.bin"));
  sqlite.close();
  const files: File[] = [];
  const context: ImsgContext = {
    executable: process.env.IMESSAGE_TEST_CLI!,
    databasePath: db,
    platform: "darwin",
    transitFiles: {
      maxBytes: 1024 * 1024,
      async create(file) {
        files.push(file);
        return {
          fileId: "synthetic",
          name: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          downloadUrl: "http://localhost/api/files/synthetic",
        };
      },
      async read() {
        throw new Error("unused");
      },
      async delete() {
        return false;
      },
    },
  };
  return { context, db, root, files };
}

describe.skipIf(!process.env.IMESSAGE_TEST_CLI)("imsg 0.19.0 synthetic history and attachments", () => {
  it("pages tied timestamps and reaction add/remove records without changing source bytes", async () => {
    const { context, db } = await fixture();
    const before = await readFile(db);
    const messages: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 8; i++) {
      const page = (await actions.list_messages!({ limit: 1, cursor }, context)) as {
        messages: Record<string, unknown>[];
        nextCursor: string;
        hasMore: boolean;
      };
      messages.push(...page.messages);
      cursor = page.nextCursor;
      if (!page.hasMore) break;
    }
    expect(messages[0]).toMatchObject({
      chat_name: "Synthetic",
      chat_participants: ["fixture@example.invalid", "silent@example.invalid"],
    });
    expect(messages.map((m) => m.guid)).toEqual(["first", "second", "reaction", "remove"]);
    expect(messages[2]).toMatchObject({ is_reaction: true, is_reaction_add: true, reacted_to_guid: "first" });
    expect(messages[3]).toMatchObject({ is_reaction: true, is_reaction_add: false });
    const exact = await actions.get_message!({ chatId: 1, messageId: "first" }, context);
    expect(exact).toMatchObject({
      message: {
        guid: "first",
        chat_participants: ["fixture@example.invalid", "silent@example.invalid"],
        reactions: [],
        attachments: [{ attachmentId: "1", missing: false }],
      },
    });
    expect(JSON.stringify(exact)).not.toContain("original_path");
    expect(await readFile(db)).toEqual(before);
    const empty = await actions.list_messages!({ cursor }, context);
    expect(empty).toMatchObject({ messages: [], hasMore: false, nextCursor: cursor });
    await expect(actions.list_messages!({ cursor, chatId: 2 }, context)).rejects.toMatchObject({ status: 409 });
    await rename(db, db + ".old");
    await writeFile(db, before);
    await expect(actions.list_messages!({ cursor }, context)).rejects.toMatchObject({ status: 409 });
  });

  it("downloads exact original bytes and rejects wrong message/chat, traversal, symlinks, unsends, and oversize files", async () => {
    const { context, db, root, files } = await fixture();
    const input = { chatId: 1, messageId: "first", attachmentId: "1" };
    await actions.download_attachment!(input, context);
    expect(new Uint8Array(await files[0]!.arrayBuffer())).toEqual(new Uint8Array([0, 255, 128, 1]));
    await expect(actions.download_attachment!({ ...input, chatId: 2 }, context)).rejects.toMatchObject({ status: 404 });
    await expect(actions.download_attachment!({ ...input, messageId: "second" }, context)).rejects.toMatchObject({
      status: 404,
    });
    await expect(actions.download_attachment!({ ...input, path: "/etc/passwd" }, context)).rejects.toMatchObject({
      status: 400,
    });
    const sqlite = new DatabaseSync(db);
    sqlite.prepare("UPDATE attachment SET filename=?").run(join(root, "chat.db"));
    await expect(actions.download_attachment!(input, context)).rejects.toMatchObject({ status: 403 });
    await symlink(join(root, "Attachments", "file.bin"), join(root, "Attachments", "link.bin"));
    sqlite.prepare("UPDATE attachment SET filename=?").run(join(root, "Attachments", "link.bin"));
    await expect(actions.download_attachment!(input, context)).rejects.toMatchObject({ status: 403 });
    sqlite.prepare("UPDATE attachment SET filename=?").run(join(root, "Attachments", "file.bin"));
    context.transitFiles = { ...context.transitFiles!, maxBytes: 3 };
    await expect(actions.download_attachment!(input, context)).rejects.toMatchObject({ status: 413 });
    sqlite.exec("UPDATE message SET date_retracted=789004802000000000 WHERE ROWID=1");
    sqlite.close();
    await expect(actions.download_attachment!(input, context)).rejects.toMatchObject({ status: 410 });
  });
  it("preserves originals during PNG conversion and clears unsent message content", async () => {
    const { context, db, root, files } = await fixture();
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
      "base64",
    );
    const path = join(root, "Attachments", "pixel.png");
    await writeFile(path, png);
    const sqlite = new DatabaseSync(db);
    sqlite
      .prepare("UPDATE attachment SET filename=?,transfer_name='pixel.png',mime_type='image/png',total_bytes=?")
      .run(path, png.length);
    await actions.download_attachment!(
      { chatId: 1, messageId: "first", attachmentId: "1", representation: "png" },
      context,
    );
    expect(files[0]!.type).toBe("image/png");
    expect(Buffer.from(await files[0]!.arrayBuffer()).subarray(0, 8)).toEqual(png.subarray(0, 8));
    expect(await readFile(path)).toEqual(png);
    sqlite.exec("UPDATE message SET date_retracted=789004802000000000 WHERE ROWID=1");
    sqlite.close();
    expect(await actions.get_message!({ chatId: 1, messageId: "first" }, context)).toMatchObject({
      message: { text: "", attachments: [], reactions: [], unsent_at: expect.any(String) },
    });
  });
  it("retains messages without a chat association without treating zero as a wildcard", async () => {
    const { context, db } = await fixture();
    const sqlite = new DatabaseSync(db);
    sqlite.exec("DELETE FROM chat_message_join WHERE message_id=1");
    sqlite.close();
    const page = await actions.list_messages!({ limit: 1 }, context);
    expect(page).toMatchObject({ messages: [{ guid: "first", chat_id: 0, attachments: [{ attachmentId: "1" }] }] });
    expect(await actions.get_message!({ chatId: 0, messageId: "first" }, context)).toMatchObject({
      message: { guid: "first", chat_id: 0 },
    });
    await actions.download_attachment!({ chatId: 0, messageId: "first", attachmentId: "1" }, context);
    await expect(actions.get_message!({ chatId: 0, messageId: "second" }, context)).rejects.toMatchObject({
      status: 404,
    });
    await expect(actions.get_message!({ chatId: 1, messageId: "first" }, context)).rejects.toMatchObject({
      status: 404,
    });
  });
  it("recognizes location-sharing notices only from explicit source flags", async () => {
    const { context, db } = await fixture();
    const sqlite = new DatabaseSync(db);
    sqlite.exec(
      "ALTER TABLE message ADD COLUMN share_status INTEGER; ALTER TABLE message ADD COLUMN share_direction INTEGER; UPDATE message SET text='',item_type=4,group_action_type=0,share_status=1,share_direction=1 WHERE ROWID=2;",
    );
    expect(await actions.get_message!({ chatId: 1, messageId: "second" }, context)).toMatchObject({
      message: { text: "", event: { type: "location_sharing", state: "stopped", direction: "incoming" } },
    });
    sqlite.exec("UPDATE message SET item_type=9 WHERE ROWID=2");
    sqlite.close();
    const result = (await actions.get_message!({ chatId: 1, messageId: "second" }, context)) as {
      message: Record<string, unknown>;
    };
    expect(result.message.event).toBeUndefined();
  });
});
