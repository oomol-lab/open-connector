import { Validator } from "@cfworker/json-schema";
import { simpleParser } from "mailparser";
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { provider } from "./definition.ts";
import { gmailActionHandlers } from "./executors.ts";

const input = { messageId: "source", to: "recipient@example.com" };
const context = { userId: "me", accessToken: "forward-token" };
const sourceBody = [
  "--inner",
  "Content-Type: text/html; charset=utf-8",
  "",
  '<p>会议纪要</p><img src="cid:logo">',
  "--inner",
  "Content-Type: image/png",
  "Content-Disposition: inline; filename=logo.png",
  "Content-ID: <logo>",
  "Content-Transfer-Encoding: base64",
  "",
  "AQID",
  "--inner",
  "Content-Type: application/octet-stream",
  "Content-Disposition: attachment; filename=report.bin",
  "Content-Transfer-Encoding: base64",
  "",
  "AP//YQ==",
  "--inner--",
  "",
].join("\r\n");
const subject = "会议纪要 📧";
const source = [
  "From: 原寄件人 <sender@example.com>",
  "To: old@example.com",
  "Cc: old-cc@example.com",
  "Bcc: old-bcc@example.com,",
  " private@example.com",
  "Resent-Bcc: hidden@example.com",
  "Delivered-To: owner@example.com",
  "Received: private mail routing",
  "Reply-To: replies@example.com",
  "In-Reply-To: <parent@example.com>",
  "References: <ancestor@example.com>",
  "Subject: =?utf-8?B?" + Buffer.from(subject).toString("base64") + "?=",
  "MIME-Version: 1.0",
  "Content-Type: multipart/related;",
  ' boundary="inner"',
  "",
  sourceBody,
].join("\r\n");

function original(text = source, id = input.messageId) {
  return Response.json({ raw: Buffer.from(text).toString("base64url"), id });
}

function fixture(reply: Response, message = original()) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(message).mockResolvedValueOnce(reply);
  return { ...context, fetcher };
}

describe("Gmail forwarding as an attached message", () => {
  it("sends a separate MIME message to explicit recipients, preserving the original body and attachments", async () => {
    const test = fixture(Response.json({ id: "new", threadId: "thread" }));
    const data = {
      ...input,
      to: [input.to, "other@example.com"],
      cc: "copy@example.com",
      bcc: ["secret@example.com"],
      body: "请查收 🙂",
    };
    const action = provider.actions.find((item) => item.name === "forward_email")!;
    expect(validateActionInput(action, data).valid).toBe(true);
    const result = await gmailActionHandlers.forward_email(data, test);
    expect(result).toEqual({ messageId: "new", threadId: "thread" });
    expect(new Validator(action.outputSchema).validate(result).valid).toBe(true);
    expect(test.fetcher).toHaveBeenCalledTimes(2);
    expect(test.fetcher.mock.calls[0]![0]).toBe(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/source?format=raw&fields=id,raw",
    );
    const [url, init] = test.fetcher.mock.calls[1]!;
    expect(url).toBe(
      "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media&fields=id%2CthreadId",
    );
    expect(init).toMatchObject({
      method: "POST",
      redirect: "manual",
      headers: {
        "authorization": "Bearer forward-token",
        "content-type": "message/rfc822",
      },
    });
    const bytes = Buffer.from(await new Response(init?.body).arrayBuffer());
    const message = await simpleParser(bytes);
    expect(message.to).toMatchObject({ value: [{ address: input.to }, { address: "other@example.com" }] });
    expect(message.cc).toMatchObject({ value: [{ address: "copy@example.com" }] });
    expect(message.bcc).toMatchObject({ value: [{ address: "secret@example.com" }] });
    expect(message.from).toBeUndefined();
    expect(message.inReplyTo).toBeUndefined();
    expect(message.references).toBeUndefined();
    expect(message.subject).toBe("Fwd: " + subject);
    expect(message.text?.trim()).toBe(data.body);
    expect(message.attachments).toHaveLength(1);
    const attached = message.attachments[0]!;
    expect(attached).toMatchObject({ filename: "forwarded.eml", contentType: "message/rfc822" });
    expect(attached.content.toString()).toContain(sourceBody);
    expect(attached.content.toString()).not.toMatch(/Bcc:|private|hidden|owner|replies|ancestor/i);
    const nested = await simpleParser(attached.content);
    expect(nested.from).toMatchObject({ value: [{ name: "原寄件人", address: "sender@example.com" }] });
    expect(nested.subject).toBe(subject);
    expect(nested.to).toMatchObject({ value: [{ address: "old@example.com" }] });
    expect(nested.cc).toMatchObject({ value: [{ address: "old-cc@example.com" }] });
    expect(nested.attachments).toHaveLength(2);
    expect(nested.attachments[0]!.cid).toBe("logo");
    expect(nested.attachments[1]!.content).toEqual(Buffer.from([0, 255, 255, 97]));
  });

  it("creates a draft without sending, accepting a custom subject and HTML cover note", async () => {
    const test = fixture(Response.json({ id: "draft", message: { id: "message", threadId: "thread" } }));
    const data = { ...input, subject: "转发给你", body: "<p>你好</p>", isHtml: true };
    const action = provider.actions.find((item) => item.name === "create_forward_draft")!;
    expect(validateActionInput(action, data).valid).toBe(true);
    const result = await gmailActionHandlers.create_forward_draft(data, test);
    expect(result).toEqual({ draftId: "draft", messageId: "message", threadId: "thread" });
    expect(new Validator(action.outputSchema).validate(result).valid).toBe(true);
    expect(test.fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = test.fetcher.mock.calls[1]!;
    expect(url).toBe(
      "https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=media&fields=id%2Cmessage%28id%2CthreadId%29",
    );
    const message = await simpleParser(Buffer.from(await new Response(init?.body).arrayBuffer()));
    expect(message.subject).toBe(data.subject);
    expect(message.html).toContain(data.body);
    expect(message.to).toMatchObject({ value: [{ address: input.to }] });
    expect(message.cc).toBeUndefined();
    expect(message.bcc).toBeUndefined();
  });

  it("supports a missing cover note and an unencoded UTF-8 source subject", async () => {
    const test = fixture(Response.json({ id: "draft" }), original("Subject: Résumé\n\nHello"));
    const result = await gmailActionHandlers.create_forward_draft(input, test);
    expect(result).toMatchObject({ draftId: "draft" });
    const message = await simpleParser(
      Buffer.from(await new Response(test.fetcher.mock.calls[1]![1]?.body).arrayBuffer()),
    );
    expect(message.subject).toBe("Fwd: Résumé");
    expect(message.attachments[0]!.content.toString()).toContain("Hello");
  });

  it("accepts legal extension field names without preserving private headers or their continuations", async () => {
    const text = [
      "X-Route/[1]@source: internal metadata",
      " private continuation",
      "Subject: Hello\tworld",
      "X-Route/[1]@source: other metadata",
      "Bcc: hidden@example.com",
      "",
      "Body",
    ].join("\r\n");
    const test = fixture(Response.json({ id: "draft" }), original(text));
    await gmailActionHandlers.create_forward_draft(input, test);
    const message = await simpleParser(
      Buffer.from(await new Response(test.fetcher.mock.calls[1]![1]?.body).arrayBuffer()),
    );
    expect(message.subject).toBe("Fwd: Hello world");
    expect(message.attachments[0]!.content.toString()).toBe("Subject: Hello\tworld\r\n\r\nBody");
  });

  it.each([
    { to: undefined },
    { to: [] },
    { to: [input.to, "not-an-email"] },
    { cc: "bad@example.com\r\nBcc: hidden@example.com" },
    { bcc: null },
    { messageId: ".." },
    { messageId: "source\udc00" },
  ])("rejects invalid identifiers and recipients before reading Gmail %#", async (overrides) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      gmailActionHandlers.forward_email({ ...input, ...overrides }, { ...context, fetcher }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { text: source, id: "different" },
    { text: "Subject: No separator" },
    { text: "Subject: " + "a".repeat(256 * 1024) + "\r\n\r\nBody" },
    { text: "Bcc: undisclosed@example.com\r\n\r\nNo visible mail headers" },
  ])("never uploads a mismatched or malformed message %#", async ({ text, id }) => {
    const test = fixture(Response.json({ id: "unexpected" }), original(text, id));
    await expect(gmailActionHandlers.forward_email(input, test)).rejects.toMatchObject({ status: 502 });
    expect(test.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    "Subject: First\r\nSuBjEcT: Second",
    "Subject: Hello\r\nContent-Type: text/plain\r\nContent-Type: text/html",
    "Subject: =?utf-8?Q?Hi=0ABcc:_other@example.com?=",
    "Subject: Hi\x00hidden",
    "Subject: Hi\r\n folded\rBcc: hidden@example.com",
    "Subject: Hi\r\nBcc : hidden@example.com",
    " No previous header\r\nSubject: Hi",
  ])("rejects ambiguous or invalid upstream headers as a forward source error %#", async (headers) => {
    const test = fixture(Response.json({ id: "unexpected" }), original(headers + "\r\n\r\nHello"));
    await expect(gmailActionHandlers.forward_email(input, test)).rejects.toMatchObject({
      status: 502,
      message: expect.stringMatching(/^Gmail forward source/),
    });
    expect(test.fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not let a subject override bypass ambiguous source validation", async () => {
    const test = fixture(Response.json({ id: "unexpected" }), original("Subject: A\r\nSubject: B\r\n\r\nBody"));
    await expect(
      gmailActionHandlers.create_forward_draft({ ...input, subject: "Override" }, test),
    ).rejects.toMatchObject({
      status: 502,
    });
    expect(test.fetcher).toHaveBeenCalledTimes(1);
  });

  it("still rejects an invalid caller-supplied subject as input", async () => {
    const test = fixture(Response.json({ id: "unexpected" }));
    const subject = "Hi\r\nBcc: other@example.com";
    await expect(gmailActionHandlers.forward_email({ ...input, subject }, test)).rejects.toMatchObject({ status: 400 });
    expect(test.fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not upload after cancellation", async () => {
    const abort = new AbortController();
    const fetcher = vi.fn<typeof fetch>(async () => {
      abort.abort();
      return original();
    });
    await expect(
      gmailActionHandlers.forward_email(input, { ...context, fetcher, signal: abort.signal }),
    ).rejects.toMatchObject({ status: 504 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("only accepts the original message directly from Gmail", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.redirect("https://example.com/redirected", 302));
    await expect(gmailActionHandlers.forward_email(input, { ...context, fetcher })).rejects.toMatchObject({
      status: 302,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![1]?.redirect).toBe("manual");
  });

  it("preserves Gmail quota classification and never retries a failed upload", async () => {
    const test = fixture(Response.json({ error: { errors: [{ reason: "dailyLimitExceeded" }] } }, { status: 403 }));
    await expect(gmailActionHandlers.forward_email(input, test)).rejects.toMatchObject({
      status: 403,
      quotaExhausted: true,
    });
    expect(test.fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["", "not JSON", "{}", '{"id":10}'])("never replays an upload after an invalid response %#", async (body) => {
    const test = fixture(new Response(body));
    await expect(gmailActionHandlers.forward_email(input, test)).rejects.toMatchObject({ status: 502 });
    expect(test.fetcher).toHaveBeenCalledTimes(2);
  });
});
