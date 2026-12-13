import type { HermesContext } from "./runtime.ts";

import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { hermesHandlers } from "./runtime.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("rejects invalid page sizes before opening a database", async () => {
  const root = join(await realpath(tmpdir()), "absent-hermes-home");
  for (const handler of [hermesHandlers.list_conversations!, hermesHandlers.list_messages!]) {
    await expect(handler({ limit: 0, conversationId: "a" }, { root })).rejects.toMatchObject({
      status: 400,
      message: "Page size must be between 1 and 200.",
    });
  }
});

it("rejects a symlinked source directory before looking for a database inside it", async () => {
  const context = await fixture();
  const link = join(context.root, "linked-home");
  // A dangling target proves child lookup never ran: that would return ENOENT.
  await symlink(join(context.root, "absent-home"), link);
  await expect(hermesHandlers.get_profile!({}, { root: link })).rejects.toMatchObject({ status: 403 });
});

async function fixture(): Promise<HermesContext> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "hermes-history-test-")));
  roots.push(root);
  await writeFile(join(root, "install_id"), "synthetic-installation");
  const db = new DatabaseSync(join(root, "state.db"));
  db.exec(`CREATE TABLE sessions(id TEXT PRIMARY KEY,title TEXT,source TEXT,parent_session_id TEXT,started_at REAL,ended_at REAL,last_activity_at REAL,archived INTEGER);
    CREATE TABLE messages(id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,timestamp REAL,active INTEGER,compacted INTEGER,tool_name TEXT,tool_calls TEXT);
    INSERT INTO sessions VALUES('a','First','cli',NULL,1000,NULL,NULL,0),('b','Archived','cli',NULL,2000,NULL,NULL,1);
    INSERT INTO messages VALUES(1,'a','user','Original',1000,0,1,NULL,NULL),(2,'a','assistant','Reply',1001,1,0,NULL,NULL);`);
  db.exec(`ALTER TABLE messages ADD COLUMN finish_reason TEXT;
    ALTER TABLE sessions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE messages ADD COLUMN display_kind TEXT;
    ALTER TABLE messages ADD COLUMN codex_message_items TEXT;`);
  db.close();
  return { root };
}

it("paginates archived sessions and retained branches without changing source bytes", async () => {
  const context = await fixture();
  const before = await readFile(join(context.root, "state.db"));
  await expect(hermesHandlers.list_conversations!({ limit: 1 }, context)).resolves.toMatchObject({
    conversations: [{ id: "a" }],
    nextCursor: "a",
  });
  await expect(hermesHandlers.list_conversations!({ limit: 1, cursor: "a" }, context)).resolves.toMatchObject({
    conversations: [{ id: "b", archived: true }],
    nextCursor: null,
  });
  await expect(hermesHandlers.list_messages!({ conversationId: "a", limit: 1 }, context)).resolves.toMatchObject({
    messages: [{ id: "1", active: false, compacted: true, createdAt: "1970-01-01T00:16:40.000Z" }],
    nextCursor: "1",
  });
  await expect(hermesHandlers.list_messages!({ conversationId: "a", cursor: "1" }, context)).resolves.toMatchObject({
    messages: [{ id: "2" }],
    nextCursor: null,
  });
  expect(await readFile(join(context.root, "state.db"))).toEqual(before);
  await expect(hermesHandlers.list_messages!({ conversationId: "missing" }, context)).rejects.toMatchObject({
    status: 404,
  });
});

it("sees messages added after an earlier read and exports large messages intact", async () => {
  const context = await fixture();
  await hermesHandlers.list_messages!({ conversationId: "a" }, context);
  const db = new DatabaseSync(join(context.root, "state.db"));
  const content = "x".repeat(1_100_000);
  db.prepare(
    "INSERT INTO messages(id,session_id,role,content,timestamp,active,compacted,tool_name,tool_calls) VALUES(3,'a','tool',?,2001,1,0,'example',NULL)",
  ).run(content);
  db.close();
  let exported: File | undefined;
  context.transitFiles = {
    maxBytes: Infinity,
    async read() {
      throw new Error("unused");
    },
    async delete() {
      return false;
    },
    async create(file) {
      exported = file;
      return {
        fileId: "synthetic",
        downloadUrl: "https://example.invalid/file",
        name: file.name,
        sizeBytes: file.size,
        mimeType: file.type,
      };
    },
  };
  await hermesHandlers.export_messages!({ conversationId: "a", cursor: "2" }, context);
  expect(JSON.parse(await exported!.text()).messages[0].text).toBe(content);
  await expect(hermesHandlers.get_conversation!({ conversationId: "a" }, context)).resolves.toMatchObject({
    updatedAt: "1970-01-01T00:33:21.000Z",
  });
});

it("only downloads existing Hermes media and refuses symlink and external references", async () => {
  const context = await fixture();
  await mkdir(join(context.root, "attachments"));
  const inside = join(context.root, "attachments", "safe.txt"),
    outside = join(context.root, "unrelated.txt"),
    linked = join(context.root, "attachments", "linked.txt");
  await writeFile(inside, "safe");
  await writeFile(outside, "unrelated");
  await symlink(outside, linked);
  const db = new DatabaseSync(join(context.root, "state.db"));
  const content = JSON.stringify(
    [
      inside,
      outside,
      linked,
      "https://example.invalid/a",
      join(context.root, "attachments") + "/../attachments/safe.txt",
    ].map((path) => ({ type: "file", file: { path } })),
  );
  db.prepare("UPDATE messages SET content=? WHERE id=1").run(content);
  db.close();
  await expect(hermesHandlers.list_messages!({ conversationId: "a", limit: 1 }, context)).resolves.toMatchObject({
    messages: [
      {
        attachments: [
          { available: true },
          { available: false },
          { available: false },
          { available: false },
          { available: false },
        ],
      },
    ],
  });
  context.transitFiles = {
    maxBytes: Infinity,
    async read() {
      throw new Error("unused");
    },
    async delete() {
      return false;
    },
    async create(file) {
      return {
        fileId: "synthetic",
        downloadUrl: "https://example.invalid/file",
        name: file.name,
        sizeBytes: file.size,
        mimeType: file.type,
      };
    },
  };
  await expect(hermesHandlers.download_attachment!({ messageId: "1", index: 0 }, context)).resolves.toMatchObject({
    sizeBytes: 4,
  });
  await expect(hermesHandlers.download_attachment!({ messageId: "1", index: 2 }, context)).rejects.toMatchObject({
    status: 404,
  });
});

it("exports native completion and display markers without exporting reasoning contents", async () => {
  const context = await fixture();
  const db = new DatabaseSync(join(context.root, "state.db"));
  db.prepare("UPDATE messages SET finish_reason=?,display_kind=?,codex_message_items=? WHERE id=2").run(
    "stop",
    null,
    JSON.stringify([{ phase: "commentary" }, { phase: "final_answer", content: "private reasoning fixture" }]),
  );
  db.prepare("UPDATE messages SET display_kind=? WHERE id=1").run("async_delegation_complete");
  db.close();
  const result = await hermesHandlers.list_messages!({ conversationId: "a" }, context);
  expect(result).toMatchObject({
    messages: [
      { id: "1", displayKind: "async_delegation_complete", finishReason: null, phase: null, sessionHidden: false },
      { id: "2", displayKind: null, finishReason: "stop", phase: "final_answer", sessionHidden: false },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("private reasoning fixture");
});

it("recognizes current media cache directories without granting access to other caches", async () => {
  const context = await fixture();
  const refs = [];
  for (const folder of ["images", "audio", "videos", "documents", "screenshots", "web", "spillover", "images-other"]) {
    const directory = join(context.root, "cache", folder);
    await mkdir(directory, { recursive: true });
    const path = join(directory, "file.txt");
    await writeFile(path, "synthetic");
    refs.push({ type: "file", file: { path } });
  }
  const db = new DatabaseSync(join(context.root, "state.db"));
  db.prepare("UPDATE messages SET content=? WHERE id=1").run(JSON.stringify(refs));
  db.close();
  const result = await hermesHandlers.list_messages!({ conversationId: "a", limit: 1 }, context);
  expect(result).toMatchObject({
    messages: [
      { attachments: [true, true, true, true, true, false, false, false].map((available) => ({ available })) },
    ],
  });
});
