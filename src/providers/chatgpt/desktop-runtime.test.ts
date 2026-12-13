import type { BrowserResult } from "./browser-policy.ts";

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { desktopHandlers } from "./desktop-runtime.ts";
import { DesktopStore } from "./desktop-store.ts";

let directory: string;
const since = 100_000;
const accountId = "user:workspace";

function node(id: string, text: string, createdAt: number, updatedAt: number | null = null, role = "assistant") {
  return {
    parent: null,
    message: { id, author: { role }, content: { parts: [text] }, create_time: createdAt, update_time: updatedAt },
  };
}

function conversation(id: string, mapping: Record<string, ReturnType<typeof node>>, archived = false) {
  return { conversation_id: id, title: id, create_time: 10, update_time: 120, is_archived: archived, mapping };
}

function readStore<T>(read: (store: DesktopStore) => T): T {
  const store = new DesktopStore(directory);
  try {
    return read(store);
  } finally {
    store.close();
  }
}

function bindStore(): void {
  const store = new DesktopStore(directory, true);
  try {
    store.bindRemote(accountId, since);
  } finally {
    store.close();
  }
}

beforeEach(() => {
  mkdirSync(".tmp", { recursive: true });
  directory = mkdtempSync(join(process.cwd(), ".tmp/chatgpt-runtime-test-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("preserves the original two captured IDs and cutoff while obtaining exact source dates and complete new text", async () => {
  const store = new DesktopStore(directory, true);
  const job = store.plan(
    {
      pinnedThreads: [],
      threads: [{ id: "chat", kind: "chatgpt", title: "chat", updatedAt: 10 }],
      unavailableSources: [],
    },
    since,
  ).jobs[0]!;
  store.accept(
    job,
    {
      thread: { id: "chat", kind: "chatgpt", title: "chat", createdAt: 10 },
      turns: [
        {
          id: "seed-turn",
          startedAt: 10,
          items: [
            { id: "retained-user", type: "userMessage", content: [{ type: "text", text: "original question" }] },
            { id: "retained-answer", type: "agentMessage", text: "original answer" },
          ],
        },
      ],
      page: { hasMore: false, nextCursor: null },
    },
    since + 1,
  );
  const identity = store.profile().accountId;
  store.close();
  const fullText = "Complete new message 🦊 ".repeat(2000);
  const read = vi.fn(async () => ({
    accountId,
    data: conversation("chat", {
      "retained-user": node("retained-user", "original question", 10.123, null, "user"),
      "retained-answer": node("retained-answer", "original answer corrected", 10.456),
      "old-unseen": node("old-unseen", "historical content", 9),
      "new-answer": node("new-answer", fullText, 100.789, 110.321),
      "recently-edited": node("recently-edited", "old message edited after activation", 8, 110),
      "tool-message": node("tool-message", "tool output", 111, null, "tool"),
    }),
  }));

  const context = { directory, read };
  await expect(desktopHandlers.list_messages!({ conversationId: "chat" }, context)).resolves.toMatchObject({
    messages: [
      {
        id: "new-answer",
        text: fullText,
        createdAt: "1970-01-01T00:01:40.789Z",
        updatedAt: "1970-01-01T00:01:50.321Z",
        timestampSource: "message",
        possiblyTruncated: false,
      },
      { id: "recently-edited" },
      { id: "retained-answer", text: "original answer corrected", createdAt: "1970-01-01T00:00:10.456Z" },
      { id: "retained-user", createdAt: "1970-01-01T00:00:10.123Z" },
    ],
    nextCursor: null,
  });
  const saved = readStore((s) => s.messages("chat"));
  await desktopHandlers.list_messages!({ conversationId: "chat" }, context);
  expect(readStore((s) => s.messages("chat"))).toEqual(saved);
  expect(readStore((s) => s.profile().accountId)).toBe(identity);
  expect(readStore((s) => s.captureStart())).toBe(since);
  expect(readStore((s) => s.status())).toMatchObject({ messages: 4, historicalBackfill: false });
});

it("keeps stored messages when later snapshots omit nodes and updates the same message after reopening", async () => {
  bindStore();
  const first = conversation("chat", { a: node("a", "first", 101), b: node("b", "retained", 102) });
  const second = conversation("chat", { a: node("a", "updated", 101, 121) });
  const read = vi
    .fn<() => Promise<BrowserResult>>()
    .mockResolvedValueOnce({ accountId, data: first })
    .mockResolvedValue({ accountId, data: second });
  await desktopHandlers.list_messages!({ conversationId: "chat" }, { directory, read });
  await desktopHandlers.list_messages!({ conversationId: "chat" }, { directory, read });
  expect(readStore((s) => s.messages("chat"))).toMatchObject([
    { id: "a", text: "updated", updatedAt: "1970-01-01T00:02:01.000Z" },
    { id: "b", text: "retained" },
  ]);
  await desktopHandlers.list_messages!({ conversationId: "chat" }, { directory, read });
  expect(readStore((s) => s.status())).toMatchObject({ messages: 2 });
});

it("exports and replays continuation pages from the first saved copy, including across a concurrent refresh", async () => {
  bindStore();
  const initial = conversation("chat", {
    a: node("a", "first", 101),
    c: node("c", "second", 102),
    d: node("d", "third", 103),
  });
  const later = conversation("chat", { b: node("b", "inserted", 120), c: node("c", "edited", 102, 121) });
  const read = vi
    .fn<() => Promise<BrowserResult>>()
    .mockResolvedValueOnce({ accountId, data: initial })
    .mockResolvedValueOnce({ accountId, data: later })
    .mockRejectedValue(new ProviderRequestError(429, "Rate limited"));
  const create = vi.fn(async (file: File) => ({
    name: file.name,
    fileId: "test",
    downloadUrl: "/test",
    sizeBytes: file.size,
    mimeType: file.type,
  }));
  const context = {
    directory,
    read,
    currentAccountId: async () => accountId,
    transitFiles: { maxBytes: Infinity, create, read: vi.fn(), delete: vi.fn() },
  };
  async function page(cursor?: string) {
    await desktopHandlers.export_messages!({ conversationId: "chat", limit: 1, cursor }, context);
    return JSON.parse(await create.mock.calls.at(-1)![0].text());
  }
  const first = await page();
  const newer = await page();
  expect(first.messages).toMatchObject([{ id: "a" }]);
  const second = await page(first.nextCursor);
  expect(second.messages).toMatchObject([{ id: "c", text: "second" }]);
  expect(await page(first.nextCursor)).toEqual(second);
  expect(await page(second.nextCursor)).toMatchObject({ messages: [{ id: "d" }], nextCursor: null });
  const inserted = await page(newer.nextCursor);
  expect(inserted.messages).toMatchObject([{ id: "b" }]);
  expect((await page(inserted.nextCursor)).messages).toMatchObject([{ id: "c", text: "edited" }]);
  expect(read).toHaveBeenCalledTimes(2);
  await expect(page()).rejects.toMatchObject({ status: 429 });
});

it("resumes a legacy message-ID checkpoint locally and checks the signed-in account before serving it", async () => {
  bindStore();
  const read = vi
    .fn<() => Promise<BrowserResult>>()
    .mockResolvedValueOnce({
      accountId,
      data: conversation("chat", { a: node("a", "first", 101), b: node("b", "second", 102) }),
    })
    .mockRejectedValue(new ProviderRequestError(429, "Rate limited"));
  const context = { directory, read, currentAccountId: async () => accountId };
  await desktopHandlers.list_messages!({ conversationId: "chat" }, context);
  // Simulate the original on-disk schema and a checkpoint issued before the upgrade.
  const oldDb = new DatabaseSync(join(directory, "history.sqlite"));
  oldDb.exec("DROP TRIGGER message_inserted; DROP TRIGGER message_edited; DROP TABLE message_changes;");
  oldDb.close();
  const input = { conversationId: "chat", cursor: "a" };
  await expect(desktopHandlers.list_messages!(input, context)).resolves.toMatchObject({
    messages: [{ id: "b" }],
    nextCursor: null,
  });
  await expect(
    desktopHandlers.list_messages!(input, { ...context, currentAccountId: async () => "other" }),
  ).rejects.toMatchObject({ status: 409 });
  expect(read).toHaveBeenCalledTimes(1);
});

it("rejects a remote account change without changing the stored messages or checkpoints", async () => {
  bindStore();
  const data = conversation("chat", { a: node("a", "saved", 101) });
  await desktopHandlers.list_messages!(
    { conversationId: "chat" },
    { directory, read: async () => ({ accountId, data }) },
  );
  const before = readStore((s) => ({
    status: s.status(),
    messages: s.messages("chat"),
    identity: s.profile().accountId,
  }));
  const read = async () => ({
    accountId: "different:workspace",
    data: conversation("chat", { b: node("b", "other account", 110) }),
  });
  await expect(desktopHandlers.list_messages!({ conversationId: "chat" }, { directory, read })).rejects.toMatchObject({
    status: 409,
  });
  expect(
    readStore((s) => ({ status: s.status(), messages: s.messages("chat"), identity: s.profile().accountId })),
  ).toEqual(before);
});

it("reuses a complete capture for a matching listing timestamp and propagates errors for a newer version", async () => {
  bindStore();
  const sourceUpdatedAt = new Date(120_000).toISOString();
  const input = { conversationId: "chat", sourceUpdatedAt, limit: 1 };
  const read = vi
    .fn<() => Promise<BrowserResult>>()
    .mockResolvedValueOnce({
      accountId,
      data: conversation("chat", { a: node("a", "first", 101), b: node("b", "second", 102) }),
    })
    .mockRejectedValue(new ProviderRequestError(429, "Rate limited"));
  const context = { directory, read, currentAccountId: async () => accountId };
  const first = await desktopHandlers.list_messages!(input, context);
  expect(first).toMatchObject({ messages: [{ id: "a" }] });
  await expect(desktopHandlers.list_messages!(input, context)).resolves.toEqual(first);
  // A store upgraded in place can also prove the complete read from per-message provenance.
  const db = new DatabaseSync(join(directory, "history.sqlite"));
  db.prepare("UPDATE threads SET state=json_remove(state,'$.remoteCaptured') WHERE id=?").run("chat");
  db.close();
  await expect(desktopHandlers.list_messages!(input, context)).resolves.toEqual(first);
  await expect(
    desktopHandlers.list_messages!(input, { ...context, currentAccountId: async () => "other" }),
  ).rejects.toMatchObject({ status: 409 });
  expect(read).toHaveBeenCalledTimes(1);
  await expect(
    desktopHandlers.list_messages!({ ...input, sourceUpdatedAt: new Date(121_000).toISOString() }, context),
  ).rejects.toMatchObject({ status: 429 });
  expect(read).toHaveBeenCalledTimes(2);
});

it("discovers more than one source page of new conversations and stops at the cutoff without downloading historical bodies", async () => {
  bindStore();
  const rows = Array.from({ length: 105 }, (_, index) => ({
    id: `new-${String(index).padStart(3, "0")}`,
    title: "new",
    create_time: 101,
    update_time: 200 - index / 10,
  }));
  const read = vi.fn(async (path: string) => {
    expect(path.startsWith("conversations?")).toBe(true);
    const offset = new URL(path, "https://chatgpt.com/backend-api/").searchParams.get("offset");
    if (offset === "0") return { accountId, data: { items: rows.slice(0, 100), total: 1000 } };
    if (offset === "100")
      return {
        accountId,
        data: {
          items: [...rows.slice(100), { id: "old", title: "old", create_time: 1, update_time: 99 }],
          total: 1000,
        },
      };
    throw new Error("Read beyond activation cutoff");
  });
  const first = await desktopHandlers.list_conversations!({}, { directory, read });
  expect(first).toMatchObject({ nextCursor: "new-099" });
  expect(first).toHaveProperty("conversations.length", 100);
  const second = await desktopHandlers.list_conversations!({ cursor: "new-099" }, { directory, read });
  expect(second).toMatchObject({ nextCursor: null });
  expect(second).toHaveProperty("conversations.length", 5);
  expect(read).toHaveBeenCalledTimes(4);
  expect(readStore((s) => s.status())).toMatchObject({ messages: 0 });
});

it("routes archived enumeration separately and retains prior captured records outside the source page", async () => {
  bindStore();
  await desktopHandlers.list_messages!(
    { conversationId: "retained" },
    {
      directory,
      read: async () => ({ accountId, data: conversation("retained", { a: node("a", "saved", 101) }, true) }),
    },
  );
  const read = vi.fn(async (path: string) => {
    const archived = new URL(path, "https://chatgpt.com/backend-api/").searchParams.get("is_archived") === "true";
    return {
      accountId,
      data: { items: [{ id: archived ? "archived-new" : "active-new", title: "new", update_time: 110 }] },
    };
  });
  await expect(desktopHandlers.list_conversations!({}, { directory, read })).resolves.toMatchObject({
    conversations: [{ id: "active-new", archived: false }],
    nextCursor: null,
  });
  await expect(desktopHandlers.list_conversations!({ archived: true }, { directory, read })).resolves.toMatchObject({
    conversations: [
      { id: "archived-new", archived: true },
      { id: "retained", archived: true },
    ],
    nextCursor: null,
  });
});

it("propagates a remote read failure without returning an empty successful source or advancing capture", async () => {
  bindStore();
  const before = readStore((s) => s.status());
  const read = vi.fn(async () => {
    throw new ProviderRequestError(503, "History temporarily unavailable");
  });
  for (const action of ["get_profile", "list_conversations", "list_messages"]) {
    await expect(desktopHandlers[action]!({ conversationId: "chat" }, { directory, read })).rejects.toMatchObject({
      status: 503,
    });
  }
  expect(readStore((s) => s.status())).toEqual(before);
});

it("rejects a repeated full source page instead of requesting pages indefinitely", async () => {
  bindStore();
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: `recent-${index}`,
    title: "recent",
    update_time: 110,
  }));
  let calls = 0;
  const read = vi.fn(async () => {
    if (++calls > 2) throw new Error("Repeated source page was not detected");
    return { accountId, data: { items: rows } };
  });
  await expect(desktopHandlers.list_conversations!({}, { directory, read })).rejects.toMatchObject({ status: 502 });
  expect(read).toHaveBeenCalledTimes(2);
  expect(readStore((s) => s.status())).toMatchObject({ lastListedAt: null, messages: 0 });
});
