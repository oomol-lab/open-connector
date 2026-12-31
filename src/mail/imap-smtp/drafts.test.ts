import { simpleParser } from "mailparser";
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { mailDraftByteLimit } from "./config.ts";
import { mailFixture } from "./test-mailbox.ts";

const folder = "草稿箱";
const list = async () => [{ path: folder, flags: new Set(["\\Drafts"]) }];
const draft = { uid: 7, flags: new Set(["\\Draft"]) };
const content = { subject: "本周小结", text: "Draft text", to: ["reader@example.com"], bcc: ["blind@example.com"] };

describe("IMAP draft storage", () => {
  it("keeps the original Bcc and fetched attachment bytes in a single APPEND without SMTP", async () => {
    const smtp = vi.fn();
    const fetcher = vi.fn(async () => new Response("fixture file"));
    const append = vi.fn(async (_path: string, _source: Buffer) => ({ uidValidity: 42n, uid: 7 }));
    const { client, run } = mailFixture({ list, append }, smtp, fetcher);
    const result = await run("save_draft", {
      ...content,
      attachments: [{ filename: "example.txt", contentUrl: "https://example.org/file" }],
    });
    expect(append).toHaveBeenCalledExactlyOnceWith(folder, expect.any(Buffer), ["\\Draft", "\\Seen"]);
    expect(client.mailboxOpen).not.toHaveBeenCalled();
    expect(smtp).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
    const parsed = await simpleParser(append.mock.calls[0]![1]);
    expect(parsed.subject).toBe(content.subject);
    expect(parsed.text?.trim()).toBe(content.text);
    expect(parsed.bcc).toMatchObject({ value: [{ address: content.bcc[0] }] });
    expect(parsed.attachments[0]?.content.toString()).toBe("fixture file");
    expect(result).toEqual({ status: "saved", folder, uid: 7, uidValidity: "42", messageId: parsed.messageId });
  });

  it("identifies an unaddressed draft by its exact Message-ID, not UIDNEXT or sequence number", async () => {
    let messageId: string | undefined;
    const append = vi.fn(async (_path: string, source: Buffer) => {
      messageId = (await simpleParser(source)).messageId;
      return { seq: 91 };
    });
    const { client, run } = mailFixture({
      list,
      append,
      search: vi.fn(async () => [7]),
      fetchOne: async () => ({ ...draft, envelope: { messageId } }),
    });
    const result = await run("save_draft", { text: "In progress" });
    expect(result).toEqual({ status: "saved", folder, uid: 7, uidValidity: "42", messageId });
    expect(client.search).toHaveBeenCalledWith({ draft: true, header: { "Message-ID": messageId } }, { uid: true });
    expect(client.mailboxOpen).toHaveBeenCalledWith(folder, { readOnly: true });
  });

  it.each([{ hits: [8, 9] }, { hits: [7] }, { hits: [] }])(
    "never guesses a UID or retries APPEND after a lookup miss",
    async ({ hits }) => {
      const { client, run } = mailFixture({
        list,
        append: vi.fn(async () => ({ seq: 7 })),
        search: async () => hits,
        fetchOne: async () => ({ ...draft, envelope: { messageId: "<unrelated@example.org>" } }),
      });
      await expect(run("save_draft", content)).resolves.toMatchObject({
        status: "saved",
        uid: null,
        uidValidity: null,
      });
      expect(client.append).toHaveBeenCalledOnce();
    },
  );

  it("returns the Message-ID for reconciliation if the APPEND response is lost", async () => {
    const append = vi.fn().mockRejectedValueOnce(new Error("socket closed"));
    const { run } = mailFixture({ list, append });
    const result = await run("save_draft", content);
    const stored = await simpleParser(append.mock.calls[0]![1]);
    expect(result).toEqual({ folder, status: "unknown", uid: null, uidValidity: null, messageId: stored.messageId });
    expect(append).toHaveBeenCalledOnce();
  });

  it.each([{ responseStatus: "NO" }, { responseStatus: "BAD" }, { serverResponseCode: "APPENDLIMIT" }])(
    "surfaces a definitive APPEND rejection",
    async (details) => {
      const append = vi.fn().mockRejectedValueOnce(Object.assign(new Error("APPEND refused"), details));
      const { run } = mailFixture({ list, append });
      await expect(run("save_draft", content)).rejects.toMatchObject({ status: 502, message: "APPEND refused" });
      expect(append).toHaveBeenCalledOnce();
    },
  );

  it("checks the whole encoded message before writing", async () => {
    const { client, run } = mailFixture({ list, append: vi.fn() });
    await expect(run("save_draft", { text: "x".repeat(mailDraftByteLimit) })).rejects.toMatchObject({ status: 400 });
    expect(client.append).not.toHaveBeenCalled();
    expect(client.logout).toHaveBeenCalledOnce();
  });

  it("applies an aggregate attachment cap even without content lengths", async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array(3 * 1024 * 1024)));
    const { client, run } = mailFixture({ list, append: vi.fn() }, undefined, fetcher);
    const file = { filename: "example.bin", contentUrl: "https://example.org/file" };
    await expect(run("save_draft", { ...content, attachments: [file, file] })).rejects.toMatchObject({ status: 400 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(client.connect).not.toHaveBeenCalled();
  });

  it("does not send untrusted attachment URLs to the fetcher", async () => {
    const fetcher = vi.fn();
    const { run } = mailFixture({ list }, undefined, fetcher);
    await expect(
      run("save_draft", { ...content, attachments: [{ filename: "x", contentUrl: "file:///etc/passwd" }] }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the selected draft's envelope and bounded MIME body reads", async () => {
    const { client, run } = mailFixture({
      list,
      fetchOne: vi
        .fn()
        .mockResolvedValueOnce({
          ...draft,
          bodyStructure: { type: "text/plain", size: 5 },
          envelope: { bcc: [{ address: "blind@example.com" }] },
        })
        .mockResolvedValueOnce({ bodyParts: new Map([["1", Buffer.from("hello")]]) }),
    });
    await expect(run("get_draft", { uid: 7, expectedUidValidity: "42" })).resolves.toMatchObject({
      folder,
      uidValidity: "42",
      summary: { uid: 7 },
      bcc: [{ email: "blind@example.com" }],
      text: "hello",
      truncated: false,
    });
    expect(client.mailboxOpen).toHaveBeenCalledWith(folder, { readOnly: true });
  });

  it.each([
    false,
    { uid: 8, flags: new Set(["\\Draft"]) },
    { uid: 7, flags: new Set() },
    { uid: 7, flags: new Set(["\\Draft", "\\deleted"]) },
  ])("refuses a missing, mismatched, non-draft or deleted message", async (message) => {
    const { client, run } = mailFixture({ list, fetchOne: vi.fn(async () => message) });
    await expect(run("get_draft", { uid: 7 })).rejects.toMatchObject({ status: 400 });
    expect(client.fetchOne).toHaveBeenCalledOnce();
  });
});
