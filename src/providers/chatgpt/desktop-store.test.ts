import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { desktopHandlers } from "./desktop-runtime.ts";
import { DesktopStore } from "./desktop-store.ts";

let directory: string;
let store: DesktopStore;
const since = 100_000;
function listing(rows: { id: string; updatedAt: number }[]) {
  return {
    pinnedThreads: [],
    threads: rows.map((t) => ({ ...t, kind: "chatgpt", title: t.id })),
    unavailableSources: [],
  };
}
function turn(id: string, startedAt: number, text = id) {
  return { id, startedAt, items: [{ id: `${id}-message`, type: "agentMessage", text }] };
}
function page(id: string, turns: ReturnType<typeof turn>[], nextCursor: string | null = null) {
  return {
    thread: { id, kind: "chatgpt", title: id, createdAt: 1 },
    turns,
    page: { hasMore: nextCursor !== null, nextCursor },
  };
}
beforeEach(() => {
  mkdirSync(".tmp", { recursive: true });
  directory = mkdtempSync(join(process.cwd(), ".tmp/chatgpt-desktop-test-"));
  store = new DesktopStore(directory, true);
});
afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

it("baselines old chats without history backfill and retains only the latest-turn activation sample", () => {
  const jobs = store.plan(
    listing([
      { id: "old", updatedAt: 1 },
      { id: "latest", updatedAt: 2 },
    ]),
    since,
  ).jobs;
  for (const job of jobs) store.accept(job, page(job.threadId, [turn(`${job.threadId}-turn`, 10)]), since + 1);
  expect(store.messages("old")).toHaveLength(0);
  expect(store.messages("latest")).toHaveLength(1);
  expect(store.status()).toMatchObject({ messages: 1, pending: 0, historicalBackfill: false });
  const identity = store.profile().accountId;
  store.close();
  store = new DesktopStore(directory, true);
  expect(store.profile().accountId).toBe(identity);
});

it("captures later replies and edits, preserves completed records outside the recent window, and deduplicates replay", () => {
  for (const job of store.plan(listing([{ id: "chat", updatedAt: 1 }]), since).jobs)
    store.accept(job, page("chat", [turn("old", 10)]), since + 1);
  const next = store.plan(listing([{ id: "chat", updatedAt: 110 }]), 111_000).jobs[0]!;
  store.accept(
    next,
    page("chat", [turn("new", 110), turn("old", 10, "edited old message"), turn("history", 1)]),
    112_000,
  );
  expect(store.messages("chat").map((m) => m.text)).toEqual(["new", "edited old message"]);
  const repeat = store.plan(listing([{ id: "chat", updatedAt: 110 }]), 113_000).jobs[0]!;
  expect(
    store.accept(repeat, page("chat", [turn("new", 110), turn("old", 10, "edited old message")]), 114_000).changed,
  ).toBe(0);
  store.plan(listing([]), 115_000);
  expect(store.messages("chat")).toHaveLength(2);
});

it("resumes a partially captured new chat after restart and rolls back a repeated cursor", () => {
  store.plan(listing([]), since);
  const job = store.plan(listing([{ id: "new-chat", updatedAt: 120 }]), 120_000).jobs[0]!;
  const first = store.accept(job, page("new-chat", [turn("second", 120)], "older"), 121_000);
  expect(first.next?.cursor).toBe("older");
  store.close();
  store = new DesktopStore(directory, true);
  const resumed = store.plan(listing([]), 122_000).jobs[0]!;
  expect(resumed.cursor).toBe("older");
  expect(() => store.accept(resumed, page("new-chat", [turn("bad", 119)], "older"))).toThrow("cursor");
  expect(store.messages("new-chat")).toHaveLength(1);
  store.accept(resumed, page("new-chat", [turn("first", 110), turn("historic", 1)], "irrelevant-history"), 123_000);
  expect(store.messages("new-chat").map((m) => m.text)).toEqual(["first", "second"]);
  expect(store.status()).toMatchObject({ pending: 0 });
  expect(() => store.accept(job, page("new-chat", []))).toThrow("stale");
});

it("captures new messages added to an old baseline turn and flags the desktop text ceiling", () => {
  for (const job of store.plan(
    listing([
      { id: "chat", updatedAt: 1 },
      { id: "seed", updatedAt: 2 },
    ]),
    since,
  ).jobs)
    store.accept(job, page(job.threadId, [turn("old", 10)]), since + 1);
  const job = store.plan(listing([{ id: "chat", updatedAt: 111 }]), 112_000).jobs.find((j) => j.threadId === "chat")!;
  const updated = turn("old", 10);
  updated.items.push({ id: "new-assistant-message", type: "agentMessage", text: "x".repeat(20000) });
  store.accept(job, page("chat", [updated]), 113_000);
  expect(store.messages("chat")).toMatchObject([
    {
      id: "new-assistant-message",
      possiblyTruncated: true,
      timestampSource: "turn",
      createdAt: "1970-01-01T00:00:10.000Z",
    },
  ]);
});

it("reports a lost discovery window and leaves state unchanged on unavailable desktop sources", () => {
  store.plan(listing(Array.from({ length: 50 }, (_, i) => ({ id: `a-${i}`, updatedAt: i }))), since);
  store.plan(listing(Array.from({ length: 50 }, (_, i) => ({ id: `b-${i}`, updatedAt: i }))), since + 1);
  expect(store.status()).toMatchObject({ discoveryGapAt: new Date(since + 1).toISOString() });
  const before = store.status();
  expect(() => store.plan({ ...listing([]), unavailableSources: ["chatgpt"] })).toThrow("incomplete");
  expect(store.status()).toEqual(before);
});

it("serves captured content through existing provider actions and separates archived listings", async () => {
  const job = store.plan(listing([{ id: "chat", updatedAt: 1 }]), since).jobs[0]!;
  store.accept(job, page("chat", [turn("old", 10)]), since + 1);
  const context = {
    directory,
    read: async (path: string) => ({
      accountId: "user:workspace",
      data: path.startsWith("conversation/")
        ? {
            conversation_id: "chat",
            title: "chat",
            create_time: 1,
            update_time: 10,
            current_node: "old-message",
            mapping: {
              "old-message": {
                parent: null,
                message: {
                  id: "old-message",
                  author: { role: "assistant" },
                  content: { parts: ["old"] },
                  create_time: 10,
                },
              },
            },
          }
        : { items: [] },
    }),
  };
  expect(await desktopHandlers.get_profile!({}, context)).toHaveProperty("accountId", store.profile().accountId);
  expect(await desktopHandlers.list_messages!({ conversationId: "chat" }, context)).toMatchObject({
    messages: [{ text: "old" }],
    nextCursor: null,
  });
  store.plan(
    { ...listing([]), archivedThreads: [{ id: "chat", kind: "chatgpt", title: "chat", updatedAt: 1 }] },
    since + 2,
  );
  expect(await desktopHandlers.list_conversations!({}, context)).toMatchObject({ conversations: [] });
  expect(await desktopHandlers.list_conversations!({ archived: true }, context)).toMatchObject({
    conversations: [{ id: "chat", archived: true }],
  });
  await expect(desktopHandlers.download_attachment!({}, context)).rejects.toMatchObject({ status: 503 });
});

it("rejects a symlinked storage parent before following it", () => {
  const link = join(directory, "link");
  symlinkSync(directory, link);
  expect(() => new DesktopStore(join(link, "child"), true)).toThrow("symlinks");
});

it("retains known source dates when a later read omits them", () => {
  const job = store.plan(listing([{ id: "chat", updatedAt: 1 }]), since).jobs[0]!;
  store.accept(job, page("chat", [turn("old", 10)]), since + 1);
  const next = store.plan(listing([{ id: "chat", updatedAt: 110 }]), 111_000).jobs[0]!;
  const response = page("chat", [turn("old", 10, "edited")]);
  store.accept(
    next,
    {
      ...response,
      thread: { ...response.thread, createdAt: null },
      turns: [{ ...response.turns[0], startedAt: null }],
    },
    112_000,
  );
  expect(store.messages("chat")[0]?.createdAt).toBe("1970-01-01T00:00:10.000Z");
  expect(store.conversations()[0]?.createdAt).toBe("1970-01-01T00:00:01.000Z");
  expect(store.status()).toMatchObject({ missingSourceDatesAt: new Date(112_000).toISOString() });
});

it("rejects a dangling database symlink instead of creating its target", () => {
  const child = join(directory, "child");
  mkdirSync(child, { mode: 0o700 });
  symlinkSync(join(directory, "missing.sqlite"), join(child, "history.sqlite"));
  expect(() => new DesktopStore(child, true)).toThrow("regular local file");
});
