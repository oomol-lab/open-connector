import type { ImsgContext } from "./process.ts";

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { parseImsgRequest, runImsg } from "./process.ts";
import { imessageLocalHandlers } from "./runtime.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(body = "process.stdout.write('')"): Promise<ImsgContext> {
  const directory = await mkdtemp(join(tmpdir(), "imessage-provider-test-"));
  directories.push(directory);
  const executable = join(directory, "fake-imsg");
  const databasePath = join(directory, "synthetic.db");
  const db = new DatabaseSync(databasePath);
  db.exec(`CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, display_name TEXT); CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT); CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, transfer_name TEXT, uti TEXT, mime_type TEXT, total_bytes INTEGER, is_sticker INTEGER);
    CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
    INSERT INTO message VALUES(3,'fixture-3'); INSERT INTO chat_message_join VALUES(1,3);
    INSERT INTO attachment VALUES(1,'/private/synthetic','fixture.txt','public.text','text/plain',12,0);
    INSERT INTO message_attachment_join VALUES(3,1);`);
  db.close();
  await writeFile(
    executable,
    `#!${process.execPath}\nif(process.argv[2]==='--version'){process.stdout.write('0.19.0');}else{${body}}\n`,
    { mode: 0o700 },
  );
  return { executable, databasePath, platform: "darwin" };
}

const chat = {
  id: 1,
  name: "Synthetic",
  identifier: "fixture@example.invalid",
  service: "iMessage",
  last_message_at: "2026-01-03T00:00:00.000Z",
};
const message = {
  id: 3,
  chat_id: 1,
  guid: "fixture-3",
  sender: "fixture@example.invalid",
  text: "Synthetic only",
  is_from_me: false,
  created_at: "2026-01-03T00:00:00.000Z",
  attachments: [
    {
      filename: "/private/synthetic",
      original_path: "/private/synthetic",
      transfer_name: "fixture.txt",
      uti: "public.text",
      mime_type: "text/plain",
      total_bytes: 12,
      is_sticker: false,
      missing: true,
    },
  ],
  reactions: [],
};

describe("imessage_local bounded reads", () => {
  it.each(["send", "watch", "rpc", "delete", "history --send"])("rejects disallowed command %s", async (command) => {
    expect(() => parseImsgRequest({ command })).toThrow("Invalid read parameters");
  });
  it.each([
    { chatId: "1 --send" },
    { chatId: 0 },
    { chatId: Number.MAX_SAFE_INTEGER + 1 },
    { chatId: 1, limit: 0 },
    { chatId: 1, limit: 501 },
    { chatId: 1, limit: 1.5 },
    { chatId: 1, start: "2026-02-30T00:00:00Z" },
    { chatId: 1, start: "2026-01-02T00:00:00Z", end: "2026-01-01T00:00:00Z" },
    { chatId: 1, participants: ["--send"] },
    { chatId: 1, participants: ["a,b"] },
    { chatId: 1, participants: ["a\n--db"] },
    { chatId: 1, db: "/other/database" },
    { chatId: 1, executable: "/bin/sh" },
    { chatId: 1, attachments: "true" },
  ])("rejects invalid history input %# before a process runs", async (input) => {
    await expect(
      imessageLocalHandlers.read_messages!(input, { executable: "/missing", platform: "darwin" }),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("passes literal argument arrays and omits inherited secrets", async () => {
    const context = await fixture(
      "process.stdout.write(JSON.stringify({args:process.argv.slice(2),secret:process.env.IMESSAGE_TEST_SECRET??null}))",
    );
    process.env.IMESSAGE_TEST_SECRET = "test-secret";
    try {
      const result = JSON.parse(
        await runImsg(
          parseImsgRequest({
            command: "history",
            chatId: 7,
            limit: 3,
            participants: ["$(touch-no-file)@example.invalid"],
            start: "2026-01-01T00:00:00Z",
            attachments: true,
          }),
          context,
        ),
      );
      expect(result).toEqual({
        args: [
          "history",
          "--db",
          context.databasePath,
          "--limit",
          "3",
          "--json",
          "--no-contacts",
          "--chat-id",
          "7",
          "--start",
          "2026-01-01T00:00:00Z",
          "--attachments",
          "--participants",
          "$(touch-no-file)@example.invalid",
        ],
        secret: null,
      });
    } finally {
      delete process.env.IMESSAGE_TEST_SECRET;
    }
  });
  it("accepts empty JSONL and distinguishes readable empty data", async () => {
    const context = await fixture();
    const status = await imessageLocalHandlers.get_status!({}, context);
    expect(status).toMatchObject({
      installed: true,
      databaseReadable: true,
      ready: true,
      hasChats: false,
    });
    expect(status).not.toHaveProperty("identity");
    expect(status).not.toHaveProperty("owner");
    await expect(imessageLocalHandlers.list_chats!({}, context)).resolves.toMatchObject({
      chats: [],
      limitReached: false,
      completeness: "unknown",
    });
  });
  it("decodes JSONL with CRLF and a final unterminated row", async () => {
    const context = await fixture(
      `process.stdout.write(${JSON.stringify(JSON.stringify(chat) + "\r\n" + JSON.stringify({ ...chat, id: 2 }))})`,
    );
    await expect(imessageLocalHandlers.list_chats!({ limit: 2 }, context)).resolves.toMatchObject({
      chats: [chat, { ...chat, id: 2 }],
      limitReached: true,
    });
  });
  it.each(["not-json", "[]", "null", "{}", JSON.stringify(chat) + "\ninvalid"])(
    "rejects malformed JSONL %# without leaking output",
    async (output) => {
      const context = await fixture(`process.stdout.write(${JSON.stringify(output)})`);
      await expect(imessageLocalHandlers.list_chats!({}, context)).rejects.toMatchObject({
        details: { reason: "malformed_output" },
      });
    },
  );
  it("strips attachment paths, extra upstream fields, and optional metadata", async () => {
    const context = await fixture(`process.stdout.write(${JSON.stringify(JSON.stringify(message))})`);
    const without = await imessageLocalHandlers.read_messages!({ chatId: 1 }, context);
    expect(JSON.stringify(without)).not.toContain("attachments");
    const withMetadata = await imessageLocalHandlers.read_messages!({ chatId: 1, attachments: true }, context);
    expect(JSON.stringify(withMetadata)).toContain("fixture.txt");
    expect(JSON.stringify(withMetadata)).not.toMatch(/private|original_path|filename/);
    expect(withMetadata).toMatchObject({ messages: [{ reactions: [] }] });
  });
  it("categorizes missing executable without exposing its path", async () => {
    const context = await fixture();
    context.executable += ".missing";
    const result = await imessageLocalHandlers.get_status!({}, context);
    expect(result).toMatchObject({ installed: false, ready: false, reason: "missing_imsg" });
    expect(JSON.stringify(result)).not.toContain(context.executable);
  });
  it("reports permission denial while preserving installed evidence", async () => {
    const context = await fixture(
      "process.stderr.write('permissionDenied /secret/database authorization denied (code: 23) PRIVATE-BODY');process.exit(1)",
    );
    const result = await imessageLocalHandlers.get_status!({}, context);
    expect(result).toMatchObject({
      installed: true,
      databaseReadable: false,
      reason: "permission_denied",
      hostProcessId: process.pid,
    });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE-BODY|\/secret\/database/);
  });
  it("does not mislabel every imsg open failure as a proven permission denial", async () => {
    const context = await fixture("process.stderr.write('permissionDenied unable to open database');process.exit(1)");
    await expect(imessageLocalHandlers.get_status!({}, context)).resolves.toMatchObject({
      reason: "database_unavailable",
    });
  });
  it("requires an explicit database and supports cancellation before spawn", async () => {
    const context = await fixture();
    await expect(imessageLocalHandlers.get_status!({}, { ...context, databasePath: undefined })).resolves.toMatchObject(
      { installed: true, databaseConfigured: false, reason: "configuration_required" },
    );
    await expect(runImsg({ command: "version" }, { ...context, signal: AbortSignal.abort() })).rejects.toMatchObject({
      details: { reason: "cancelled" },
    });
  });
  it("cancels a running child", async () => {
    const context = await fixture("setInterval(()=>{},1000)");
    const controller = new AbortController();
    const result = runImsg({ command: "chats", limit: 1 }, { ...context, signal: controller.signal });
    setTimeout(() => controller.abort(), 150);
    await expect(result).rejects.toMatchObject({ details: { reason: "cancelled" } });
  });
  it.each(["stdout", "stderr"])("caps %s without returning partial data", async (stream) => {
    const context = await fixture(`process.${stream}.write('x'.repeat(17*1024*1024));setInterval(()=>{},1000)`);
    await expect(runImsg({ command: "chats", limit: 1 }, context)).rejects.toMatchObject({
      details: { reason: "output_limit" },
    });
  });
  it("kills a process at the fixed timeout", async () => {
    const context = await fixture("setInterval(()=>{},1000)");
    await expect(runImsg({ command: "chats", limit: 1 }, context)).rejects.toMatchObject({
      details: { reason: "timeout" },
    });
  }, 20_000);
});

describe.skipIf(process.platform !== "darwin" || !process.env.IMESSAGE_TEST_CLI)(
  "installed imsg 0.19.0 with a synthetic SQLite database",
  () => {
    it("proves newest-first, pre-limit filters, inclusive start, exclusive end, and read-only bytes", async () => {
      const context = await fixture();
      await rm(context.databasePath!);
      const epoch = (value: string): number => (Date.parse(value) / 1000 - 978307200) * 1e9;
      execFileSync("/usr/bin/sqlite3", [
        context.databasePath!,
        `
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT, service_name TEXT, guid TEXT, account_id TEXT, account_login TEXT, last_addressed_handle TEXT);
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY, handle_id INTEGER, text TEXT, date INTEGER, is_from_me INTEGER, service TEXT);
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
      CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, transfer_name TEXT, uti TEXT, mime_type TEXT, total_bytes INTEGER, is_sticker INTEGER);
      CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
      INSERT INTO chat(ROWID,chat_identifier,display_name,service_name) VALUES (1,'fixture@example.invalid','Synthetic','iMessage');
      INSERT INTO handle VALUES (1,'fixture@example.invalid');
      INSERT INTO message VALUES (1,1,'synthetic-one',${epoch("2026-01-01T00:00:00Z")},0,'iMessage'),(2,1,'synthetic-two',${epoch("2026-01-02T00:00:00Z")},0,'iMessage'),(3,1,'synthetic-three',${epoch("2026-01-03T00:00:00Z")},1,'iMessage');
      INSERT INTO chat_message_join VALUES (1,1),(1,2),(1,3);
    `,
      ]);
      context.executable = process.env.IMESSAGE_TEST_CLI!;
      const before = await readFile(context.databasePath!);
      await expect(imessageLocalHandlers.get_status!({}, context)).resolves.toMatchObject({
        ready: true,
        hasChats: true,
      });
      await expect(imessageLocalHandlers.list_chats!({ limit: 1 }, context)).resolves.toMatchObject({
        chats: [{ id: 1 }],
        limitReached: true,
      });
      await expect(
        imessageLocalHandlers.read_messages!({ chatId: 1, limit: 1, end: "2026-01-03T00:00:00Z" }, context),
      ).resolves.toMatchObject({ messages: [{ id: 2 }], completeness: "unknown" });
      await expect(
        imessageLocalHandlers.read_messages!(
          {
            chatId: 1,
            limit: 3,
            start: "2026-01-01T00:00:00Z",
            end: "2026-01-03T00:00:00Z",
            participants: ["FIXTURE@example.invalid"],
            attachments: true,
          },
          context,
        ),
      ).resolves.toMatchObject({
        messages: [
          { id: 2, attachments: [] },
          { id: 1, attachments: [] },
        ],
      });
      expect(await readFile(context.databasePath!)).toEqual(before);
    });
  },
);
