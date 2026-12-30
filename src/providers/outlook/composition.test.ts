import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { provider } from "./definition.ts";
import { executors } from "./executors.ts";

const requests: Request[] = [];
const responses: Response[] = [];

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(null);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(input, init));
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    return response;
  });
});

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
  requests.length = 0;
  responses.length = 0;
});

async function execute(name: string, input: Record<string, unknown>, options: Partial<ExecutionContext> = {}) {
  const context: ExecutionContext = {
    async getCredential() {
      return {
        authType: "oauth2",
        accessToken: "test-token",
        tokenType: "Bearer",
        profile: { accountId: "id", displayName: "Test user", grantedScopes: [] },
        metadata: {},
      };
    },
    ...options,
  };
  const action = provider.actions.find((item) => item.name === name)!;
  return executeAction(action, executors[`outlook.${name}`], input, context);
}

describe("Outlook message responses", () => {
  it.each([
    ["reply_email", "reply"],
    ["reply_all", "replyAll"],
    ["forward_email", "forward"],
    ["create_reply_draft", "createReply"],
    ["create_reply_all_draft", "createReplyAll"],
    ["create_forward_draft", "createForward"],
  ])("posts %s to the correct operation and only sends when requested", async (name, op) => {
    const isDraft = op.startsWith("create");
    const draft = { id: "draft", isDraft: true };
    responses.push(isDraft ? Response.json(draft, { status: 201 }) : new Response(null, { status: 202 }));
    const result = await execute(name, {
      messageId: "id/+",
      comment: "Check this",
      toRecipients: ["user@example.org"],
      ccRecipients: [{ name: "Alex", address: "alex@example.org" }],
    });
    expect(result).toEqual({ ok: true, output: isDraft ? draft : { success: true } });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe("https://graph.microsoft.com/v1.0/me/messages/id%2F%2B/" + op);
    expect(req.method).toBe("POST");
    expect(req.headers.get("authorization")).toBe("Bearer test-token");
    expect(await req.json()).toEqual({
      comment: "Check this",
      message: {
        toRecipients: [{ emailAddress: { address: "user@example.org" } }],
        ccRecipients: [{ emailAddress: { name: "Alex", address: "alex@example.org" } }],
      },
    });
    expect(provider.actions.find((item) => item.name === name)?.requiredScopes).toEqual([
      isDraft ? "Mail.ReadWrite" : "Mail.Send",
    ]);
  });

  it("allows a replacement HTML body without a comment", async () => {
    responses.push(new Response(null, { status: 202 }));
    expect(await execute("reply_all", { messageId: "id", body: "<b>Hello</b>", isHtml: true })).toMatchObject({
      ok: true,
    });
    expect(await requests[0]!.json()).toEqual({ message: { body: { contentType: "HTML", content: "<b>Hello</b>" } } });
  });

  it("rejects conflicting body fields, missing forward recipients and dot segments before sending", async () => {
    for (const [name, input] of [
      ["reply_all", { messageId: "id", comment: "text", body: "other" }],
      ["forward_email", { messageId: "id", toRecipients: [] }],
      ["create_forward_draft", { messageId: "id" }],
      ["create_reply_draft", { messageId: ".." }],
    ] as const)
      expect(await execute(name, input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(requests).toHaveLength(0);
  });
});

function transit(body: BodyInit, size: number) {
  return {
    maxBytes: 200 * 1024 * 1024,
    response: vi.fn(async (id: string) => {
      expect(id).toBe("staged");
      return new Response(body, {
        headers: {
          "content-length": String(size),
          "content-type": "text/plain",
          "content-disposition": "attachment; filename=\"_.txt\"; filename*=UTF-8''%E4%BF%A1.txt",
        },
      });
    }),
    read: vi.fn(async (): Promise<never> => {
      throw new Error("Unexpected buffering");
    }),
    create: vi.fn(async (): Promise<never> => {
      throw new Error("Unexpected write");
    }),
    delete: vi.fn(async () => false),
  };
}

describe("Outlook attachments", () => {
  const file = { fileId: "staged" };
  it.each(["send_email", "create_draft"])("adds scoped attachments atomically to %s", async (name) => {
    const draft = name === "create_draft";
    responses.push(draft ? Response.json({ id: "draft" }) : new Response(null, { status: 202 }));
    const result = await execute(
      name,
      {
        body: "Hello",
        subject: "Subject",
        toRecipients: ["someone@example.org"],
        attachments: [file, { ...file, name: "copy.pdf", mimeType: "application/pdf" }],
      },
      { transitFiles: transit("AAA", 3) },
    );
    expect(result).toEqual({ ok: true, output: draft ? { id: "draft" } : { success: true } });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe("https://graph.microsoft.com/v1.0/me/" + (draft ? "messages" : "sendMail"));
    const body = await req.json();
    expect((draft ? body : body.message).attachments).toEqual([
      {
        "@odata.type": "#microsoft.graph.fileAttachment",
        "contentBytes": "QUFB",
        "name": "信.txt",
        "contentType": "text/plain",
      },
      {
        "@odata.type": "#microsoft.graph.fileAttachment",
        "contentBytes": "QUFB",
        "name": "copy.pdf",
        "contentType": "application/pdf",
      },
    ]);
  });

  it("adds and removes an attachment without echoing contentBytes", async () => {
    responses.push(
      Response.json({ id: "a/b", contentBytes: "QUFB" }, { status: 201 }),
      new Response(null, { status: 204 }),
    );
    const result = await execute("add_attachment", { messageId: "m/1", file }, { transitFiles: transit("AAA", 3) });
    expect(result).toEqual({
      ok: true,
      output: { messageId: "m/1", attachmentId: "a/b", name: "信.txt", sizeBytes: 3 },
    });
    expect(await execute("delete_attachment", { messageId: "m/1", attachmentId: "a/b" })).toEqual({
      ok: true,
      output: { success: true },
    });
    expect(requests.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      ["POST", "/v1.0/me/messages/m%2F1/attachments"],
      ["DELETE", "/v1.0/me/messages/m%2F1/attachments/a%2Fb"],
    ]);
    expect(await requests[0]!.json()).toEqual({
      "@odata.type": "#microsoft.graph.fileAttachment",
      "contentBytes": "QUFB",
      "name": "信.txt",
      "contentType": "text/plain",
    });
  });

  it("rejects truncated or excessive attachments before sending", async () => {
    for (const size of [2, 4, 3 * 1024 * 1024]) {
      const result = await execute(
        "send_email",
        { body: "Body", subject: "Subject", attachments: [file] },
        { transitFiles: transit("AAA", size) },
      );
      expect(result.ok).toBe(false);
    }
    expect(requests).toHaveLength(0);
  });

  it("rejects direct JSON that exceeds the request budget after Base64 encoding", async () => {
    const bytes = new Uint8Array(3 * 1024 * 1024 - 1);
    const result = await execute(
      "send_email",
      { body: "Body", subject: "Subject", attachments: [file] },
      { transitFiles: transit(bytes, bytes.length) },
    );
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("4 MiB") } });
    expect(requests).toHaveLength(0);
  });
});
