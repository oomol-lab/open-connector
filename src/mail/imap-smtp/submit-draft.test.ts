import { simpleParser } from "mailparser";
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { mailDraftByteLimit } from "./config.ts";
import { mailFixture } from "./test-mailbox.ts";

const draft = { uid: 7, flags: new Set(["\\Draft"]) };
const recipient = "reader@example.com";
const blind = "private@example.com";
const ref = { uid: 7, expectedUidValidity: "42" };
const mimeBody = [
  "--mime",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Hello",
  "--mime",
  "Content-Type: application/octet-stream",
  'Content-Disposition: attachment; filename="sample.bin"',
  "Content-Transfer-Encoding: base64",
  "",
  "AAEC/w==",
  "--mime--",
  "",
].join("\r\n");
const source = Buffer.from(
  [
    "From: other@example.org",
    "Sender: spoofy@example.org",
    "Resent-To: another@example.org",
    "X-Internal: secret",
    "To: Reader <reader@example.com>",
    "Bcc: private@example.com",
    "Subject: Draft",
    "Reply-To: support@example.org",
    "In-Reply-To: <previous@example.net>",
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed;",
    ' boundary="mime"',
    "",
    mimeBody,
  ].join("\r\n"),
);

function fixture(caps = ["UIDPLUS"], sender?: string) {
  const smtp = {
    verify: vi.fn(),
    close: vi.fn(),
    sendMail: vi.fn().mockResolvedValue({ accepted: [recipient, blind], rejected: [], response: "250 queued" }),
  };
  const createSmtp = vi.fn(() => smtp);
  const { client, run } = mailFixture(
    {
      close: vi.fn(),
      capabilities: new Map(caps.map((cap) => [cap, true])),
      list: async () => ["Drafts", "Sent", "Trash"].map((path) => ({ path, flags: new Set(["\\" + path]) })),
      fetchOne: vi.fn().mockResolvedValue({ ...draft, source, size: source.length }),
      fetchAll: vi.fn().mockResolvedValue([]),
      messageDelete: vi.fn().mockResolvedValue(true),
      append: vi.fn().mockResolvedValue({ uid: 4 }),
      messageMove: vi.fn().mockResolvedValue({ uidValidity: 70n, uidMap: new Map([[7, 19]]) }),
    },
    createSmtp,
    undefined,
    sender,
  );
  return { smtp, createSmtp, client, run };
}

describe("draft submission", () => {
  it.each([
    ["Sender@EXAMPLE.COM", "Sender@example.com"],
    ["Sender@bücher.example", "Sender@xn--bcher-kva.example"],
  ])("normalizes only the domain in %s", async (sender, expected) => {
    const { run, smtp } = fixture([], sender);
    await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "sent" });
    expect(smtp.sendMail.mock.calls[0]![0].envelope.from).toBe(expected);
  });
  it("preserves MIME bytes but replaces the sender, removes private headers and separates the SMTP envelope", async () => {
    const { client, smtp, run } = fixture();
    const result = await run("send_draft", ref);
    expect(result).toMatchObject({
      delivery: "sent",
      accepted: [recipient, blind],
      cleanup: "removed",
      sentCopy: "not_requested",
    });
    expect(client.fetchOne).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ source: { maxLength: mailDraftByteLimit + 1 } }),
      { uid: true },
    );
    expect(smtp.sendMail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        envelope: { from: "fixture@qq.com", to: [recipient, blind] },
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
    const raw: Buffer = smtp.sendMail.mock.calls[0]![0].raw;
    expect(raw.toString()).not.toMatch(/Bcc:|private@|other@|Sender:|Resent-To|X-Internal/i);
    expect(raw.toString().endsWith(mimeBody)).toBe(true);
    const sent = await simpleParser(raw);
    expect(sent.messageId).toBe(smtp.sendMail.mock.calls[0]![0].messageId);
    expect(sent.from?.value[0]?.address).toBe("fixture@qq.com");
    expect(sent.replyTo?.value[0]?.address).toBe("support@example.org");
    expect(sent.inReplyTo).toBe("<previous@example.net>");
    expect(sent.attachments[0]?.content).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(client.append).not.toHaveBeenCalled();
    expect(client.messageDelete).toHaveBeenCalledExactlyOnceWith([7], { uid: true });
    expect(smtp.close).toHaveBeenCalledOnce();
  });

  it("preserves UTF-8 MIME parameters and binary attachment data in an external draft", async () => {
    const { client, run, smtp } = fixture();
    const filename = "报告.pdf";
    const raw = Buffer.from(
      [
        "To: reader@example.com",
        'Content-Type: application/pdf; name="' + filename + '"',
        'Content-Disposition: attachment; filename="' + filename + '"',
        "Content-Transfer-Encoding: base64",
        "",
        "AAEC/w==",
      ].join("\r\n"),
    );
    client.fetchOne.mockResolvedValueOnce({ ...draft, source: raw, size: raw.length });
    smtp.sendMail.mockResolvedValueOnce({ accepted: [recipient], rejected: [] });
    await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "sent" });
    const submitted: Buffer = smtp.sendMail.mock.calls[0]![0].raw;
    expect(submitted.toString()).toContain('filename="' + filename + '"');
    expect(submitted.toString()).toContain('application/pdf; name="' + filename + '"');
    const parsed = await simpleParser(submitted);
    expect(parsed.attachments[0]?.filename).toBe(filename);
    expect(parsed.attachments[0]?.content).toEqual(Buffer.from([0, 1, 2, 255]));
  });

  it.each([
    { header: "To: undisclosed-recipients:;\r\nBcc: private@example.com", expected: [blind] },
    {
      header: "To: Team: Reader <reader@example.com>;\r\nBcc: Hidden: private@example.com;",
      expected: [recipient, blind],
    },
    {
      header: "Cc: Team: reader@example.com, cc@example.com;\r\nBcc: Undisclosed:;",
      expected: [recipient, "cc@example.com"],
    },
  ])(
    "handles RFC address groups while keeping blind recipients out of visible headers",
    async ({ header, expected }) => {
      const { client, smtp, run } = fixture();
      const raw = Buffer.from(header + "\r\n\r\nHello");
      client.fetchOne.mockResolvedValueOnce({ ...draft, source: raw, size: raw.length });
      smtp.sendMail.mockResolvedValueOnce({ accepted: expected, rejected: [] });
      await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "sent", accepted: expected });
      const submitted = smtp.sendMail.mock.calls[0]![0];
      expect(submitted.envelope.to).toEqual(expected);
      expect(submitted.raw.toString()).not.toMatch(/Bcc:|private@example\.com/i);
    },
  );

  it("only appends a Sent copy on request", async () => {
    const { client, smtp, run } = fixture();
    await expect(run("send_draft", { ...ref, saveToSent: true })).resolves.toMatchObject({
      delivery: "sent",
      sentCopy: "saved",
      cleanup: "removed",
    });
    expect(client.append).toHaveBeenCalledExactlyOnceWith("Sent", smtp.sendMail.mock.calls[0]![0].raw, ["\\Seen"]);
  });

  it.each(["append", "delete", "verify", "close", "logout"])("preserves SMTP success after %s errors", async (step) => {
    const { client, smtp, run } = fixture();
    const failure = new Error("lost connection");
    if (step === "append") client.append.mockRejectedValueOnce(failure);
    if (step === "delete") client.messageDelete.mockRejectedValueOnce(failure);
    if (step === "verify") client.fetchAll.mockRejectedValueOnce(failure);
    if (step === "close")
      smtp.close.mockImplementationOnce(() => {
        throw failure;
      });
    if (step === "logout") {
      vi.mocked(client.logout).mockRejectedValueOnce(failure);
      client.close.mockImplementationOnce(() => {
        throw failure;
      });
    }
    const result = await run("send_draft", { ...ref, saveToSent: true });
    expect(result).toMatchObject({
      delivery: "sent",
      sentCopy: step === "append" ? "unknown" : "saved",
      cleanup: step === "append" ? "retained" : step === "delete" || step === "verify" ? "unknown" : "removed",
    });
    if (step === "append") expect(client.messageDelete).not.toHaveBeenCalled();
    expect(smtp.sendMail).toHaveBeenCalledOnce();
  });

  it("does not treat an empty FETCH after disconnection as confirmed removal", async () => {
    const { client, smtp, run } = fixture();
    client.messageDelete.mockImplementationOnce(async () => {
      Object.assign(client, { usable: false, mailbox: false });
      return true;
    });
    await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "sent", cleanup: "unknown" });
    expect(smtp.sendMail).toHaveBeenCalledOnce();
  });

  it("never risks an unscoped EXPUNGE when UIDPLUS is unavailable", async () => {
    const { client, run } = fixture([]);
    await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "sent", cleanup: "retained" });
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it.each(["partial", "unknown"])("retains the original on %s submission without replay", async (delivery) => {
    const { client, smtp, run } = fixture();
    if (delivery === "unknown") smtp.sendMail.mockRejectedValueOnce(new Error("connection lost after DATA"));
    else smtp.sendMail.mockResolvedValueOnce({ accepted: [recipient], rejected: [blind] });
    await expect(run("send_draft", { ...ref, saveToSent: true })).resolves.toMatchObject({
      delivery,
      cleanup: "retained",
      sentCopy: "skipped",
    });
    expect(client.messageDelete).not.toHaveBeenCalled();
    expect(client.append).not.toHaveBeenCalled();
    expect(smtp.sendMail).toHaveBeenCalledOnce();
  });

  it.each([
    { code: "ECONNREFUSED", status: 502 },
    { code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN", status: 502 },
    { code: "EDNS", command: "CONN", status: 502 },
    { code: "ETLS", command: "STARTTLS", status: 502 },
    { code: "ESOCKET", originalCode: "ERR_TLS_CERT_ALTNAME_INVALID", command: "CONN", status: 502 },
    { code: "ETIMEDOUT", timeoutType: "GREETING_TIMEOUT", status: 504 },
    { code: "ETIMEDOUT", timeoutType: "CONNECT_TIMEOUT", status: 504 },
    { code: "ETIMEDOUT", timeoutType: "UPGRADE_TIMEOUT", command: "CONN", status: 504 },
    { code: "ECONNECTION", command: "EHLO", status: 502 },
  ])("surfaces a pre-submission $code failure and retains the draft", async ({ status, ...details }) => {
    const { client, smtp, run } = fixture();
    smtp.sendMail.mockRejectedValueOnce(Object.assign(new Error("SMTP setup failed"), details));
    await expect(run("send_draft", ref)).rejects.toMatchObject({ status, message: "SMTP setup failed" });
    expect(client.messageDelete).not.toHaveBeenCalled();
    expect(smtp.sendMail).toHaveBeenCalledOnce();
  });

  it.each([
    { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT" },
    { code: "ECONNECTION" },
    { code: "ESOCKET", originalCode: "ECONNRESET" },
  ])("treats lost final acknowledgements as ambiguous even when the command is CONN", async (details) => {
    const { client, smtp, run } = fixture();
    smtp.sendMail.mockRejectedValueOnce(Object.assign(new Error("connection lost"), details, { command: "CONN" }));
    await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "unknown", cleanup: "retained" });
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it("surfaces a definitive SMTP rejection without removing the draft", async () => {
    const { client, smtp, run } = fixture();
    smtp.sendMail.mockRejectedValueOnce(
      Object.assign(new Error("envelope rejected"), { code: "EENVELOPE", responseCode: 550 }),
    );
    await expect(run("send_draft", ref)).rejects.toMatchObject({ status: 502 });
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it.each([
    false,
    { ...draft, flags: new Set() },
    { ...draft, flags: new Set(["\\Draft", "\\Deleted"]) },
    { ...draft, source, size: source.length + 1 },
    { ...draft, source },
    { ...draft, source: Buffer.alloc(mailDraftByteLimit + 1), size: mailDraftByteLimit + 1 },
    ...[
      "Subject: Missing recipient",
      "To: invalid-address",
      "To: Undisclosed:;",
      "To: Team: reader@example.com, invalid;",
      'To: reader@example.org\r\nContent-Disposition: attachment; filename="\xff.pdf"',
      "To: a@example.org\r\nContent-Type: text/plain\r\nContent-Type: text/html",
    ].map((headers) => {
      const raw = Buffer.from(headers + "\r\n\r\nHello", "latin1");
      return { ...draft, source: raw, size: raw.length };
    }),
  ])("refuses missing, unsafe or incomplete draft data before opening SMTP", async (message) => {
    const { client, createSmtp, run } = fixture();
    client.fetchOne.mockResolvedValueOnce(message);
    await expect(run("send_draft", ref)).rejects.toMatchObject({ status: 400 });
    expect(createSmtp).not.toHaveBeenCalled();
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it.each([false, { uid: 7, flags: new Set() }, { uid: 7, flags: new Set(["\\Deleted", "\\Draft"]) }])(
    "does not claim the original draft was retained if it vanished or changed after SMTP",
    async (current) => {
      const { client, run } = fixture();
      client.fetchOne.mockResolvedValueOnce({ ...draft, source, size: source.length }).mockResolvedValueOnce(current);
      await expect(run("send_draft", ref)).resolves.toMatchObject({ delivery: "sent", cleanup: "unknown" });
      expect(client.messageDelete).not.toHaveBeenCalled();
    },
  );

  it.each(["send_draft", "delete_draft"] as const)("checks UIDVALIDITY before %s", async (action) => {
    const { client, createSmtp, run } = fixture();
    await expect(run(action, { ...ref, expectedUidValidity: "41" })).rejects.toMatchObject({ status: 400 });
    expect(client.fetchOne).not.toHaveBeenCalled();
    expect(createSmtp).not.toHaveBeenCalled();
    expect(client.messageMove).not.toHaveBeenCalled();
  });

  it("moves only verified drafts to Trash and never invokes SMTP", async () => {
    const { client, createSmtp, run } = fixture(["MOVE"]);
    client.fetchAll.mockResolvedValueOnce([{ uid: 7, flags: new Set() }]);
    await expect(run("delete_draft", ref)).rejects.toMatchObject({ status: 400 });
    client.fetchAll.mockResolvedValueOnce([{ uid: 7, flags: new Set(["\\draft"]) }]);
    await expect(run("delete_draft", ref)).resolves.toMatchObject({
      targetFolder: "Trash",
      results: [{ uid: 7, targetUid: 19, status: "success" }],
    });
    expect(client.messageMove).toHaveBeenCalledExactlyOnceWith([7], "Trash", { uid: true });
    expect(client.messageDelete).not.toHaveBeenCalled();
    expect(createSmtp).not.toHaveBeenCalled();
  });
});
