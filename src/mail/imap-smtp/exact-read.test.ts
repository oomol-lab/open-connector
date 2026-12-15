import { describe, it, expect, vi } from "vitest";
import { createMailProtocol } from "./protocol.ts";

const credential = {
  email: "fixture@example.com",
  authorizationCode: "fixture",
  imapHost: "imap.example.com",
  smtpHost: "smtp.example.com",
};

describe("IMAP UIDVALIDITY checks", () => {
  it.each([42n, undefined])(
    "rejects a mismatched or absent UIDVALIDITY (%s) before fetching a UID",
    async (uidValidity) => {
      const fetchOne = vi.fn();
      const mailboxOpen = vi.fn(async () => ({ uidValidity }));
      const client = { connect: async () => {}, logout: async () => {}, list: async () => [], mailboxOpen, fetchOne };
      const protocol = createMailProtocol(
        { displayName: "Fixture", attachmentFallbackPrefix: "fixture" },
        { createImapClient: () => client },
      );
      await expect(
        protocol.fetchMessage(credential, "INBOX", 1, { maxBytes: 1024, expectedUidValidity: "41" }),
      ).rejects.toThrow(/UIDVALIDITY/);
      expect(mailboxOpen).toHaveBeenCalledWith("INBOX", { readOnly: true });
      expect(fetchOne).not.toHaveBeenCalled();
    },
  );

  it("fetches only the requested UID after matching the selected mailbox", async () => {
    const fetchOne = vi.fn(async (_uid: number) => ({ uid: 7, envelope: {}, bodyStructure: {} }));
    const client = {
      connect: async () => {},
      logout: async () => {},
      list: async () => [],
      mailboxOpen: async () => ({ uidValidity: 42n }),
      fetchOne,
    };
    const protocol = createMailProtocol(
      { displayName: "Fixture", attachmentFallbackPrefix: "fixture" },
      { createImapClient: () => client },
    );
    await protocol.fetchMessage(credential, "INBOX", 7, { maxBytes: 1024, expectedUidValidity: "42" });
    expect(fetchOne.mock.calls.length).toBe(1);
    expect(fetchOne.mock.calls[0]?.[0]).toBe(7);
  });
});
