import { describe, it, expect, vi } from "vitest";
import { createMailProtocol } from "./protocol.ts";
import { executeMailAction } from "./runtime.ts";

const credential = {
  email: "fixture@example.com",
  authorizationCode: "fixture",
  imapHost: "imap.example.com",
  smtpHost: "smtp.example.com",
};

const config = {
  service: "generic_imap" as const,
  displayName: "Fixture",
  attachmentFallbackPrefix: "fixture",
  connectAuthMessage: "Fixture",
  readCredential: () => credential,
};

it("lists a single attachment without a part number as section 1", async () => {
  const bodyStructure = {
    type: "application/pdf",
    disposition: "attachment",
    dispositionParameters: { filename: "report.pdf" },
  };
  const client = {
    connect: async () => {},
    logout: async () => {},
    list: async () => [],
    mailboxOpen: async () => ({}),
    fetchOne: async () => ({ uid: 7, bodyStructure }),
  };
  const protocol = createMailProtocol(config, { createImapClient: () => client });
  await expect(protocol.fetchMessage(credential, "INBOX", 7, { maxBytes: 1024 })).resolves.toMatchObject({
    summary: { hasAttachments: true },
    attachments: [{ attachmentId: "1", filename: "report.pdf" }],
  });
});

describe("IMAP UIDVALIDITY checks", () => {
  it.each([
    { uidValidity: 42n, status: 400 },
    { uidValidity: undefined, status: 502 },
  ])(
    "rejects a mismatched or absent UIDVALIDITY ($uidValidity) before fetching a UID",
    async ({ uidValidity, status }) => {
      const fetchOne = vi.fn();
      const mailboxOpen = vi.fn(async () => ({ uidValidity }));
      const client = { connect: async () => {}, logout: async () => {}, list: async () => [], mailboxOpen, fetchOne };
      const protocol = createMailProtocol(config, { createImapClient: () => client });
      await expect(
        executeMailAction(
          "get_email",
          { folder: "Archive", uid: 1, expectedUidValidity: "41" },
          { values: {}, fetcher: fetch, protocol, config },
        ),
      ).rejects.toMatchObject({ status, message: expect.stringMatching(/UIDVALIDITY/) });
      expect(mailboxOpen).toHaveBeenCalledWith("Archive", { readOnly: true });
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
    const protocol = createMailProtocol(config, { createImapClient: () => client });
    await protocol.fetchMessage(credential, "INBOX", 7, { maxBytes: 1024, expectedUidValidity: "42" });
    expect(fetchOne.mock.calls.length).toBe(1);
    expect(fetchOne.mock.calls[0]?.[0]).toBe(7);
  });
});

it.each(["mark_email_read", "mark_email_unread"] as const)("rejects a missing UID for %s", async (action) => {
  const client = {
    connect: async () => {},
    logout: async () => {},
    list: async () => [],
    mailboxOpen: async () => ({}),
    usable: true,
    mailbox: {},
    fetchAll: async () => [],
    messageFlagsAdd: async () => true,
    messageFlagsRemove: async () => true,
  };
  const protocol = createMailProtocol(config, { createImapClient: () => client });
  await expect(
    executeMailAction(action, { uid: 404 }, { values: {}, fetcher: fetch, protocol, config }),
  ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("UID does not exist") });
});
