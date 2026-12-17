import type { GmailMessageResource } from "./message.ts";

import { Validator } from "@cfworker/json-schema";
import { simpleParser } from "mailparser";
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { defaultProviderJsonMaxResponseBytes } from "../provider-runtime.ts";
import { gmailActions } from "./actions.ts";
import { gmailActionHandlers } from "./executors.ts";
import { encodeMimeMessage } from "./mime.ts";

const suppliedAttachments = [
  { filename: "report.txt", mimeType: "text/plain", contentBase64: Buffer.from("report bytes").toString("base64") },
  { mimeType: "image/png", contentId: "logo", contentBase64: Buffer.from([0, 137, 255]).toString("base64") },
];
const html = '  <p>hello<img src="cid:logo"></p>\n ';

function fixture(initialRaw?: string) {
  let raw = initialRaw ?? "";
  let revision = 0;
  let storedThreadId = "thread-1";
  const requests: Array<{ url: URL; init: RequestInit }> = [];
  const sent: string[] = [];
  const responseIds = { messageId: true, threadId: true };
  const target: GmailMessageResource = {
    id: "original",
    threadId: "thread-1",
    internalDate: "1000",
    payload: {
      headers: [
        { name: "Subject", value: "Topic" },
        { name: "From", value: "sender@example.com" },
        { name: "Message-ID", value: "<original@example.com>" },
        { name: "References", value: "<root@example.com>" },
      ],
    },
  };
  const messages = [target];
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ url, init });
    const threadMatch = url.pathname.match(/\/threads\/([^/]+)$/);
    if (threadMatch && !init.method) {
      return Response.json({
        id: threadMatch[1],
        messages: messages.filter((message) => message.threadId === threadMatch[1]),
      });
    }
    const messageMatch = url.pathname.match(/\/messages\/([^/]+)$/);
    if (messageMatch && !init.method) {
      const message = messages.find((message) => message.id === messageMatch[1]);
      if (!message) return Response.json({ error: { message: "Message not found" } }, { status: 404 });
      return Response.json(message);
    }
    if (url.pathname.endsWith("/drafts") && !init.method) {
      return Response.json({
        drafts: [
          {
            id: "draft-1",
            message: {
              id: responseIds.messageId ? `message-${revision}` : undefined,
              threadId: responseIds.threadId ? storedThreadId : undefined,
            },
          },
        ],
        nextPageToken: "next-page",
      });
    }
    if (url.pathname.endsWith("/drafts/draft-1") && !init.method) {
      const format = url.searchParams.get("format");
      expect(["raw", "full"]).toContain(format);
      return Response.json({
        id: "draft-1",
        message: {
          id: responseIds.messageId ? `message-${revision}` : undefined,
          threadId: responseIds.threadId ? storedThreadId : undefined,
          raw: format === "raw" ? raw : undefined,
          payload: format === "full" ? target.payload : undefined,
        },
      });
    }
    const body = JSON.parse(String(init.body));
    if (url.pathname.endsWith("/messages/send")) {
      sent.push(body.raw);
      return Response.json({
        id: "sent-1",
        threadId: responseIds.threadId ? (body.threadId ?? storedThreadId) : undefined,
      });
    }
    if (url.pathname.endsWith("/drafts/send")) {
      expect(body).toEqual({ id: "draft-1" });
      sent.push(raw);
      return Response.json({ id: "sent-1", threadId: responseIds.threadId ? storedThreadId : undefined });
    }
    if (!url.pathname.endsWith("/drafts") && !url.pathname.endsWith("/drafts/draft-1")) {
      throw new Error(`Unexpected Gmail request: ${init.method ?? "GET"} ${url.pathname}`);
    }
    raw = body.message.raw;
    revision += 1;
    storedThreadId = body.message.threadId ?? storedThreadId;
    return Response.json({
      id: "draft-1",
      message: {
        id: responseIds.messageId ? `message-${revision}` : undefined,
        threadId: responseIds.threadId ? storedThreadId : undefined,
      },
    });
  };
  return {
    context: { userId: "me", accessToken: "gmail-token", fetcher },
    requests,
    sent,
    responseIds,
    raw: () => raw,
  };
}

describe("Gmail attachment workflows", () => {
  it.each(["string", "array"])("preserves Unicode recipients in %s address lists when sending", async (format) => {
    const addresses = '"张三, 研发" <first@example.com>, 李四 <second@example.com>';
    const recipients = format === "array" ? [addresses] : addresses;
    const test = fixture();
    await gmailActionHandlers.send_email(
      { to: addresses, cc: recipients, bcc: recipients, body: "hello" },
      test.context,
    );
    const parsed = await simpleParser(Buffer.from(test.sent[0]!, "base64url"));
    const expected = {
      value: [
        { name: "张三, 研发", address: "first@example.com" },
        { name: "李四", address: "second@example.com" },
      ],
    };
    expect(parsed.to).toMatchObject(expected);
    expect(parsed.cc).toMatchObject(expected);
    expect(parsed.bcc).toMatchObject(expected);
  });

  it.each([
    { name: "send_email", handler: gmailActionHandlers.send_email, sends: true, reply: false },
    { name: "create_draft", handler: gmailActionHandlers.create_draft, sends: false, reply: false },
    { name: "create_email_draft", handler: gmailActionHandlers.create_email_draft, sends: false, reply: false },
    { name: "reply_email", handler: gmailActionHandlers.reply_email, sends: true, reply: true },
    { name: "reply_to_thread", handler: gmailActionHandlers.reply_to_thread, sends: true, reply: true },
  ])("composes supplied files and inline images through $name", async ({ handler, sends, reply }) => {
    const test = fixture();
    await handler(
      {
        to: "reader@example.com",
        subject: "Topic",
        body: html,
        isHtml: true,
        messageId: "original",
        threadId: "thread-1",
        attachments: suppliedAttachments,
      },
      test.context,
    );
    const parsed = await simpleParser(Buffer.from(sends ? test.sent[0]! : test.raw(), "base64url"), {
      skipImageLinks: true,
    });
    expect(parsed.html).toBe(html);
    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments.find((file) => file.cid === "logo")?.content).toEqual(Buffer.from([0, 137, 255]));
    expect(parsed.attachments.find((file) => file.filename === "report.txt")?.content.toString()).toBe("report bytes");
    if (reply) expect(parsed.inReplyTo).toBe("<original@example.com>");
  });

  it("creates, updates and sends the original draft without losing attachments or reply headers", async () => {
    const test = fixture();
    const created = await gmailActionHandlers.create_email_draft(
      {
        replyToMessageId: "original",
        to: "reader@example.com",
        body: html,
        isHtml: true,
        attachments: suppliedAttachments,
      },
      test.context,
    );
    expect(created).toEqual({ draftId: "draft-1", messageId: "message-1", threadId: "thread-1" });
    const originalBody = Buffer.from(test.raw(), "base64url").toString().split("\r\n\r\n").slice(1).join("\r\n\r\n");
    const edited = await gmailActionHandlers.update_draft(
      { draftId: "draft-1", subject: "Re: Topic", cc: [], bcc: "" },
      test.context,
    );
    expect(edited).toEqual({ draftId: "draft-1", messageId: "message-2", threadId: "thread-1" });
    const updated = Buffer.from(test.raw(), "base64url").toString();
    expect(updated.split("\r\n\r\n").slice(1).join("\r\n\r\n")).toBe(originalBody);
    const updateRequest = test.requests.find((request) => request.init.method === "PUT")!;
    expect(JSON.parse(String(updateRequest.init.body)).message.threadId).toBe("thread-1");
    const output = await gmailActionHandlers.send_draft({ draftId: "draft-1" }, test.context);
    expect(output).toEqual({ messageId: "sent-1", threadId: "thread-1" });
    const sent = await simpleParser(Buffer.from(test.sent[0]!, "base64url"), { skipImageLinks: true });
    expect(sent.subject).toBe("Re: Topic");
    expect(sent.inReplyTo).toBe("<original@example.com>");
    expect(sent.references).toEqual(["<root@example.com>", "<original@example.com>"]);
    expect(sent.html).toBe(html);
    expect(sent.attachments).toHaveLength(2);
  });

  it("accepts an empty body and subject when editing an ordinary draft", async () => {
    const original = encodeMimeMessage({
      to: ["reader@example.com"],
      subject: "original",
      body: html,
      isHtml: true,
    });
    const test = fixture(original);
    await gmailActionHandlers.update_draft(
      { draftId: "draft-1", subject: "", body: "", cc: [], bcc: [] },
      test.context,
    );
    const parsed = await simpleParser(Buffer.from(test.raw(), "base64url"));
    expect(parsed.subject ?? "").toBe("");
    expect(parsed.html || "").toBe("");
    expect(parsed.inReplyTo).toBeUndefined();
    expect(parsed.references).toBeUndefined();
  });

  it.each([
    { name: "body", input: { body: "Edited body" }, subject: "Original topic", body: "Edited body" },
    { name: "subject", input: { subject: "Edited topic" }, subject: "Edited topic", body: "Original body" },
  ])(
    "edits an ordinary draft's $name with its current thread ID using compose access",
    async ({ input, subject, body }) => {
      const test = fixture(
        encodeMimeMessage({ to: ["reader@example.com"], subject: "Original topic", body: "Original body" }),
      );
      let mailboxReads = 0;
      const fetcher: typeof fetch = async (request, init) => {
        const url = new URL(String(request));
        if (/\/(?:threads|messages)\/[^/]+$/.test(url.pathname)) {
          mailboxReads += 1;
          return Response.json({ error: { message: "Insufficient permission" } }, { status: 403 });
        }
        return test.context.fetcher(request, init);
      };
      const result = await gmailActionHandlers.update_draft(
        { draftId: "draft-1", threadId: "thread-1", ...input },
        { ...test.context, fetcher },
      );
      expect(result).toEqual({ draftId: "draft-1", messageId: "message-1", threadId: "thread-1" });
      expect(mailboxReads).toBe(0);
      const parsed = await simpleParser(Buffer.from(test.raw(), "base64url"));
      expect(parsed.subject).toBe(subject);
      expect(parsed.text?.trim()).toBe(body);
      expect(parsed.inReplyTo).toBeUndefined();
      expect(parsed.references).toBeUndefined();
      const update = test.requests.find((request) => request.init.method === "PUT")!;
      expect(JSON.parse(String(update.init.body)).message.threadId).toBe("thread-1");
    },
  );

  it("allows attachment-sized raw responses above the default JSON cap", async () => {
    const fileBytes = 12 * 1024 * 1024;
    const raw = encodeMimeMessage({
      to: ["reader@example.com"],
      attachments: [
        {
          mimeType: "application/octet-stream",
          contentBase64: Buffer.alloc(fileBytes, 1).toString("base64"),
          disposition: "attachment",
        },
      ],
    });
    expect(raw.length).toBeGreaterThan(defaultProviderJsonMaxResponseBytes);
    const test = fixture(raw);
    await gmailActionHandlers.update_draft({ draftId: "draft-1", subject: "large file" }, test.context);
    expect((await simpleParser(Buffer.from(test.raw(), "base64url"))).attachments[0]?.content.byteLength).toBe(
      fileBytes,
    );
    // Encoding and parsing this 12 MiB attachment needs extra time in the full concurrent suite.
  }, 30_000);

  it("refuses unavailable raw MIME and unsupported edits before updating the stored draft", async () => {
    const test = fixture();
    await expect(
      gmailActionHandlers.update_draft({ draftId: "draft-1", body: "new" }, test.context),
    ).rejects.toMatchObject({ status: 502 });
    expect(test.requests.some((request) => request.init.method === "PUT")).toBe(false);
    const signed = fixture(
      Buffer.from("Subject: signed\r\nContent-Type: multipart/signed; boundary=b\r\n\r\nopaque").toString("base64url"),
    );
    await expect(
      gmailActionHandlers.update_draft({ draftId: "draft-1", attachments: [] }, signed.context),
    ).rejects.toMatchObject({ status: 400 });
    expect(signed.requests.some((request) => request.init.method === "PUT")).toBe(false);
  });
});

describe("Gmail action ID contracts", () => {
  it.each([
    {
      name: "send_email",
      handler: gmailActionHandlers.send_email,
      input: { to: "reader@example.com", body: "New email" },
      expected: { messageId: "sent-1", threadId: "thread-1" },
    },
    {
      name: "reply_email",
      handler: gmailActionHandlers.reply_email,
      input: { messageId: "original", threadId: "thread-1", body: "Reply" },
      expected: { messageId: "sent-1", threadId: "thread-1" },
    },
    {
      name: "reply_to_thread",
      handler: gmailActionHandlers.reply_to_thread,
      input: { threadId: "thread-1", body: "Reply" },
      expected: { messageId: "sent-1", threadId: "thread-1" },
    },
    {
      name: "create_draft",
      handler: gmailActionHandlers.create_draft,
      input: { to: "reader@example.com", subject: "Draft topic", body: "Draft" },
      expected: { draftId: "draft-1", messageId: "message-1", threadId: "thread-1" },
    },
  ])(
    "returns actual Gmail IDs from $name and matches its output schema",
    async ({ name, handler, input, expected }) => {
      const test = fixture();
      const output = await handler(input, test.context);
      expect(output).toEqual(expected);
      const action = gmailActions.find((action) => action.name === name)!;
      expect(new Validator(action.outputSchema).validate(output)).toMatchObject({ valid: true });
    },
  );

  it.each([
    {
      name: "send_email",
      handler: gmailActionHandlers.send_email,
      input: { to: "reader@example.com", body: "New email" },
    },
    {
      name: "reply_email",
      handler: gmailActionHandlers.reply_email,
      input: { messageId: "original", threadId: "thread-1", body: "Reply" },
    },
    {
      name: "reply_to_thread",
      handler: gmailActionHandlers.reply_to_thread,
      input: { threadId: "thread-1", body: "Reply" },
    },
  ])("omits an unavailable thread ID instead of guessing it through $name", async ({ name, handler, input }) => {
    const test = fixture();
    test.responseIds.threadId = false;
    const output = JSON.parse(JSON.stringify(await handler(input, test.context)));
    expect(output).toEqual({ messageId: "sent-1" });
    const action = gmailActions.find((action) => action.name === name)!;
    expect(new Validator(action.outputSchema).validate(output)).toMatchObject({ valid: true });
  });

  it("keeps the nullable thread ID contract when Gmail omits it from send_draft", async () => {
    const test = fixture();
    test.responseIds.threadId = false;
    const output = await gmailActionHandlers.send_draft({ draftId: "draft-1" }, test.context);
    expect(output).toEqual({ messageId: "sent-1", threadId: null });
    const action = gmailActions.find((action) => action.name === "send_draft")!;
    expect(new Validator(action.outputSchema).validate(output)).toMatchObject({ valid: true });
  });

  it.each([
    {
      name: "create_draft",
      handler: gmailActionHandlers.create_draft,
      input: { to: "reader@example.com", subject: "Draft topic", body: "Draft" },
    },
    { name: "create_email_draft", handler: gmailActionHandlers.create_email_draft, input: { body: "Draft" } },
    {
      name: "update_draft",
      handler: gmailActionHandlers.update_draft,
      input: { draftId: "draft-1", subject: "Edited" },
    },
  ])("omits absent message and thread IDs through $name", async ({ name, handler, input }) => {
    const test = fixture(encodeMimeMessage({ to: ["reader@example.com"], subject: "Topic", body: "Draft body" }));
    test.responseIds.messageId = false;
    test.responseIds.threadId = false;
    const output = JSON.parse(JSON.stringify(await handler(input, test.context)));
    expect(output).toEqual({ draftId: "draft-1" });
    const action = gmailActions.find((action) => action.name === name)!;
    expect(new Validator(action.outputSchema).validate(output)).toMatchObject({ valid: true });
  });

  it.each([false, true])("validates list_drafts output with verbose=%s", async (verbose) => {
    const test = fixture();
    const output = JSON.parse(JSON.stringify(await gmailActionHandlers.list_drafts({ verbose }, test.context)));
    expect(output).toMatchObject({
      drafts: [{ id: "draft-1", message: { messageId: "message-0", threadId: "thread-1" } }],
      nextPageToken: "next-page",
    });
    const action = gmailActions.find((action) => action.name === "list_drafts")!;
    expect(new Validator(action.outputSchema).validate(output)).toMatchObject({ valid: true });
    if (verbose) {
      expect(output.drafts[0].message.subject).toBe("Topic");
    } else {
      expect(output.drafts[0].message).toEqual({ messageId: "message-0", threadId: "thread-1" });
      expect(test.requests).toHaveLength(1);
    }
  });
});
