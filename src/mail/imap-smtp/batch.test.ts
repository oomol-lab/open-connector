import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { mailMessageFetchByteLimit } from "./config.ts";
import { mailFixture } from "./test-mailbox.ts";

const message = (uid: number, ...flags: string[]) => ({ uid, flags: new Set(flags) });

describe("IMAP batch access", () => {
  it("fetches summaries in a single read-only UID set, restoring order and accounting for absent messages", async () => {
    const { client, run } = mailFixture({
      fetchAll: vi.fn(async () => [message(1), message(3, "\\seen"), message(99)]),
      fetchOne: vi.fn(),
    });
    await expect(
      run("batch_get_emails", { folder: "Archive", uids: [3, 2, 1], expectedUidValidity: "42" }),
    ).resolves.toMatchObject({
      folder: "Archive",
      uidValidity: "42",
      results: [
        { uid: 3, status: "success", summary: { uid: 3, seen: true } },
        { uid: 2, status: "failed", reason: "not_found" },
        { uid: 1, status: "success", summary: { uid: 1, seen: false } },
      ],
    });
    expect(client.mailboxOpen).toHaveBeenCalledWith("Archive", { readOnly: true });
    expect(client.fetchAll).toHaveBeenCalledExactlyOnceWith(
      [3, 2, 1],
      expect.objectContaining({ uid: true, envelope: true }),
      { uid: true },
    );
    expect(client.fetchOne).not.toHaveBeenCalled();
    expect(client.logout).toHaveBeenCalledOnce();
  });

  it("preserves metadata and applies the latest flags when a UID spans multiple FETCH rows", async () => {
    const { run } = mailFixture({
      fetchAll: async () => [
        { ...message(7), envelope: { subject: "Review" }, bodyStructure: { type: "text/plain", size: 5 } },
        message(7, "\\Seen"),
      ],
      fetchOne: async () => ({ uid: 7, bodyParts: new Map([["1", Buffer.from("hello")]]) }),
    });
    await expect(run("batch_get_emails", { uids: [7], includeBody: true })).resolves.toMatchObject({
      results: [
        { status: "success", summary: { subject: "Review", seen: true }, body: { text: "hello", truncated: false } },
      ],
    });
  });

  it("marks the body as truncated when FETCH returns only flags for a requested text part", async () => {
    const { run } = mailFixture({
      fetchAll: async () => [{ uid: 7, bodyStructure: { type: "text/plain", size: 5 } }],
      fetchOne: async () => message(7, "\\Seen"),
    });
    await expect(run("batch_get_emails", { uids: [7], includeBody: true })).resolves.toMatchObject({
      results: [{ body: { text: null, truncated: true } }],
    });
  });

  it("bounds the entire batch of bodies and reports a disappearance between FETCHes", async () => {
    const { client, run } = mailFixture({
      fetchAll: async () =>
        [1, 2].map((uid) => ({ uid, bodyStructure: { type: "text/plain", size: mailMessageFetchByteLimit } })),
      fetchOne: vi.fn(async (uid: number) =>
        uid === 1 ? { uid, bodyParts: new Map([["1", Buffer.from("hello")]]) } : false,
      ),
    });
    await expect(run("batch_get_emails", { uids: [1, 2], includeBody: true })).resolves.toMatchObject({
      results: [
        { uid: 1, status: "success", body: { text: "hello", truncated: true } },
        { uid: 2, status: "failed", reason: "body_unavailable" },
      ],
    });
    expect(client.fetchOne).toHaveBeenCalledWith(
      1,
      { bodyParts: [{ key: "1", maxLength: mailMessageFetchByteLimit / 2 }] },
      { uid: true },
    );
  });

  it.each(["metadata", "body"])("rejects an empty %s fetch when the session closed between commands", async (step) => {
    const { client, run } = mailFixture({ fetchAll: vi.fn(), fetchOne: vi.fn() });
    const disconnect = () => Object.assign(client, { usable: false, mailbox: false });
    client.fetchAll.mockImplementationOnce(async () => {
      if (step === "metadata") {
        disconnect();
        return [];
      }
      return [{ uid: 1, bodyStructure: { type: "text/plain", size: 4 } }];
    });
    client.fetchOne.mockImplementationOnce(async () => {
      disconnect();
      return undefined;
    });
    await expect(run("batch_get_emails", { uids: [1], includeBody: true })).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/IMAP session/),
    });
    expect(client.logout).toHaveBeenCalledOnce();
  });

  it.each(["get_email", "get_draft", "send_draft", "delete_draft"] as const)(
    "does not blame a stale UID for a closed session during %s",
    async (action) => {
      const smtp = vi.fn();
      const { run } = mailFixture(
        {
          list: async () => ["Drafts", "Trash"].map((path) => ({ path, flags: new Set(["\\" + path]) })),
          capabilities: new Map([["MOVE", true]]),
          usable: false,
          mailbox: false,
          fetchOne: async () => undefined,
          fetchAll: async () => [],
        },
        smtp,
      );
      await expect(run(action, { uid: 7 })).rejects.toMatchObject({
        status: 502,
        message: expect.stringMatching(/IMAP session/),
      });
      expect(smtp).not.toHaveBeenCalled();
    },
  );

  it("keeps a genuinely empty UID search distinct from a closed session", async () => {
    const { run } = mailFixture({ fetchAll: async () => [] });
    await expect(run("batch_get_emails", { uids: [7] })).resolves.toMatchObject({
      results: [{ uid: 7, status: "failed", reason: "not_found" }],
    });
  });

  it.each([
    { code: "ETIMEDOUT", status: 504 },
    { code: "ECONNRESET", status: 502 },
    { code: "SERVER_ERROR", status: 502 },
  ])("propagates a $code during body fetch instead of treating it as a missing UID", async ({ code, status }) => {
    const { client, run } = mailFixture({
      fetchAll: async () => [1, 2].map((uid) => ({ uid, bodyStructure: { type: "text/plain", size: 4 } })),
      fetchOne: vi.fn().mockRejectedValue(Object.assign(new Error("FETCH failed"), { code })),
    });
    await expect(run("batch_get_emails", { uids: [1, 2], includeBody: true })).rejects.toMatchObject({ status });
    expect(client.fetchOne).toHaveBeenCalledOnce();
    expect(client.logout).toHaveBeenCalledOnce();
  });

  it.each(
    [[], [1, 1], [0], [1.5], ["1:*"], [4294967296], Array.from({ length: 101 }, (_, index) => index + 1)].map(
      (uids) => ({ uids }),
    ),
  )("rejects invalid UID sets before connecting ($uids)", async ({ uids }) => {
    const { client, run } = mailFixture({});
    await expect(run("batch_mark_emails_unread", { uids })).rejects.toMatchObject({ status: 400 });
    expect(client.connect).not.toHaveBeenCalled();
  });

  it.each([{ uidValidity: 41n }, { uidValidity: 42n, readOnly: true }])(
    "does not write to a changed or read-only mailbox",
    async (mailbox) => {
      const { client, run } = mailFixture({ mailboxOpen: async () => mailbox, fetchAll: vi.fn() });
      await expect(run("batch_mark_emails_read", { uids: [5], expectedUidValidity: "42" })).rejects.toMatchObject({
        status: 400,
      });
      expect(client.fetchAll).not.toHaveBeenCalled();
    },
  );

  it("only stores changed flags, verifying individual results even after a tagged OK", async () => {
    const { client, run } = mailFixture({
      fetchAll: vi
        .fn()
        .mockResolvedValueOnce([message(1), message(2, "\\SEEN"), message(3), message(4)])
        .mockResolvedValueOnce([message(1, "\\Seen"), message(3)]),
      messageFlagsAdd: vi.fn(async () => true),
    });
    await expect(run("batch_mark_emails_read", { uids: [5, 4, 3, 2, 1] })).resolves.toMatchObject({
      results: [
        { uid: 5, status: "failed", reason: "not_found" },
        { uid: 4, status: "unknown" },
        { uid: 3, status: "failed", reason: "flag_unchanged" },
        { uid: 2, status: "success" },
        { uid: 1, status: "success" },
      ],
    });
    expect(client.messageFlagsAdd).toHaveBeenCalledExactlyOnceWith([4, 3, 1], ["\\Seen"], { uid: true });
  });

  it("reports ambiguity after disconnect without replaying a STORE", async () => {
    const { client, run } = mailFixture({
      fetchAll: async () => [message(1, "\\Seen"), message(2)],
      messageFlagsRemove: vi.fn().mockRejectedValue(new Error("socket closed")),
    });
    await expect(run("batch_mark_emails_unread", { uids: [1, 2] })).resolves.toMatchObject({
      results: [
        { uid: 1, status: "unknown" },
        { uid: 2, status: "success" },
      ],
    });
    expect(client.messageFlagsRemove).toHaveBeenCalledExactlyOnceWith([1], ["\\Seen"], { uid: true });
  });

  it("changes only Flagged, never Seen or Deleted", async () => {
    const { client, run } = mailFixture({
      fetchAll: vi
        .fn()
        .mockResolvedValueOnce([message(1, "\\Seen")])
        .mockResolvedValueOnce([message(1, "\\Seen", "\\Flagged")]),
      messageFlagsAdd: vi.fn(async () => true),
    });
    await expect(run("set_email_flag", { uid: 1, flagged: true })).resolves.toEqual({
      folder: "INBOX",
      uidValidity: "42",
      uid: 1,
      flagged: true,
    });
    expect(client.messageFlagsAdd).toHaveBeenCalledExactlyOnceWith([1], ["\\Flagged"], { uid: true });
  });
});
