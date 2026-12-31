import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { validateActionInput } from "../../core/validation.ts";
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
  const operations = [
    ["reply_email", "reply"],
    ["reply_all", "replyAll"],
    ["forward_email", "forward"],
    ["create_reply_draft", "createReply"],
    ["create_reply_all_draft", "createReplyAll"],
    ["create_forward_draft", "createForward"],
  ];

  it.each(operations)("allows at most one of comment and body in the published %s schema", (name) => {
    const action = provider.actions.find((item) => item.name === name)!;
    const input = { messageId: "id", toRecipients: ["user@example.org"] };
    expect(validateActionInput(action, input).valid).toBe(true);
    expect(validateActionInput(action, { ...input, comment: "" }).valid).toBe(true);
    expect(validateActionInput(action, { ...input, body: "text" }).valid).toBe(true);
    expect(validateActionInput(action, { ...input, body: "text", comment: "" }).valid).toBe(false);
  });

  it.each(operations)("posts %s to the correct operation and only sends when requested", async (name, op) => {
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

  it.each(["reply_email", "reply_all", "forward_email"])("allows an empty comment when sending %s", async (name) => {
    responses.push(new Response(null, { status: 202 }));
    const input =
      name === "forward_email" ? { messageId: "id", toRecipients: ["reviewer@example.org"] } : { messageId: "id" };
    expect(await execute(name, input)).toMatchObject({ ok: true });
    expect(await requests[0]!.json()).toMatchObject({ comment: "" });
  });

  it.each(["create_reply_draft", "create_reply_all_draft"])("creates %s with just a message ID", async (name) => {
    responses.push(Response.json({ id: "draft" }, { status: 201 }));
    expect(await execute(name, { messageId: "id" })).toMatchObject({ ok: true, output: { id: "draft" } });
    expect(requests[0]!.body).toBeNull();
  });

  it("rejects a malformed draft instead of reporting a successful creation without an ID", async () => {
    responses.push(Response.json({ isDraft: true }, { status: 201 }));
    expect(await execute("create_reply_draft", { messageId: "id" })).toMatchObject({ ok: false });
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

  it("accepts transit stores that only provide buffered reads", async () => {
    const stored = new File(["AAA"], "信.txt", { type: "text/plain" });
    const read = vi.fn(async () => ({
      file: stored,
      sizeBytes: stored.size,
      name: stored.name,
      mimeType: stored.type,
    }));
    responses.push(Response.json({ id: "a" }, { status: 201 }));
    const result = await execute(
      "add_attachment",
      { messageId: "draft", file },
      {
        transitFiles: { ...transit("", 0), response: undefined, read },
      },
    );
    expect(read).toHaveBeenCalledWith("staged");
    expect(result).toMatchObject({ ok: true, output: { name: stored.name, attachmentId: "a" } });
    expect(await requests[0]!.json()).toMatchObject({ contentType: stored.type, contentBytes: "QUFB" });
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

describe("Outlook upload sessions", () => {
  const file = { fileId: "staged", name: "video.mp4", mimeType: "video/mp4" };
  const input = { messageId: "msg/1", file };
  const mib = 1024 * 1024;
  const uploadUrl = "https://outlook.office.com/api/v2.0/Messages('msg')/AttachmentSessions('id')?authtoken=private";
  const session = () => Response.json({ uploadUrl, nextExpectedRanges: ["0-"] }, { status: 201 });
  it.each([3 * mib, 4 * mib, 4 * mib + 3])(
    "streams %i bytes in order, using only the session token for PUT",
    async (size) => {
      const content = new Uint8Array(size);
      for (let i = 0; i < size; i += 1003) content[i] = i % 253;
      const stream = new ReadableStream({
        start(controller) {
          for (let i = 0; i < size; i += 456321) controller.enqueue(content.subarray(i, i + 456321));
          controller.close();
        },
      });
      responses.push(session());
      for (let end = 2 * mib; end < size; end += 2 * mib)
        responses.push(Response.json({ nextExpectedRanges: [String(end)] }));
      responses.push(
        new Response(null, {
          status: 201,
          headers: { location: "https://outlook.office.com/api/v2.0/Messages('msg')/Attachments('file%2Bid%3D')" },
        }),
      );
      const result = await execute("add_attachment", input, { transitFiles: transit(stream, size) });
      expect(result).toEqual({
        ok: true,
        output: { messageId: input.messageId, attachmentId: "file+id=", name: file.name, sizeBytes: size },
      });
      const first = requests[0]!;
      expect(first.url).toBe("https://graph.microsoft.com/v1.0/me/messages/msg%2F1/attachments/createUploadSession");
      expect(first.headers.get("authorization")).toBe("Bearer test-token");
      expect(await first.json()).toEqual({
        AttachmentItem: { attachmentType: "file", name: file.name, size, contentType: file.mimeType },
      });
      let start = 0;
      for (const req of requests.slice(1)) {
        const end = Math.min(size, start + 2 * mib);
        expect(req.url).toBe(uploadUrl);
        expect(req.method).toBe("PUT");
        expect(req.headers.has("authorization")).toBe(false);
        expect(req.headers.get("content-length")).toBe(String(end - start));
        expect(req.headers.get("content-range")).toBe(`bytes ${start}-${end - 1}/${size}`);
        const bytes = await req.arrayBuffer();
        expect(Buffer.from(bytes).equals(content.subarray(start, end))).toBe(true);
        start = end;
      }
      expect(start).toBe(size);
    },
  );

  it("does not follow redirects or expose provider errors containing upload URLs", async () => {
    for (const status of [307, 403, 429]) {
      responses.push(
        session(),
        new Response(uploadUrl, {
          status,
          headers: { "location": "https://example.org/elsewhere", "retry-after": "3" },
        }),
      );
      const result = await execute("add_attachment", input, {
        transitFiles: transit(new Uint8Array(3 * mib), 3 * mib),
      });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("private");
      expect(requests).toHaveLength(2);
      requests.length = 0;
    }
  });

  it("reports an ambiguous completion without retrying or leaking a malformed Location", async () => {
    responses.push(
      session(),
      Response.json({ nextExpectedRanges: [String(2 * mib)] }),
      new Response(null, { status: 201, headers: { location: uploadUrl } }),
    );
    const result = await execute("add_attachment", input, { transitFiles: transit(new Uint8Array(3 * mib), 3 * mib) });
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("list_attachments") } });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(requests).toHaveLength(3);
  });

  it("rejects a foreign host before sending file bytes", async () => {
    responses.push(
      Response.json({ uploadUrl: "https://example.org/upload?authtoken=private", nextExpectedRanges: ["0"] }),
    );
    const result = await execute("add_attachment", input, { transitFiles: transit("x", 3 * mib) });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(requests).toHaveLength(1);
  });

  it("rejects inconsistent offsets and truncated or overlong files before the last PUT", async () => {
    for (const [length, expected] of [
      [3 * mib, 42],
      [3 * mib - 1, 2 * mib],
      [3 * mib + 1, 2 * mib],
    ] as const) {
      responses.push(session(), Response.json({ nextExpectedRanges: [String(expected)] }));
      const result = await execute("add_attachment", input, { transitFiles: transit(new Uint8Array(length), 3 * mib) });
      expect(result.ok).toBe(false);
      expect(requests.length).toBeLessThanOrEqual(2);
      requests.length = 0;
      responses.length = 0;
    }
  });

  it("cancels the stream before opening a session beyond 150 MiB", async () => {
    const cancel = vi.fn();
    const result = await execute("add_attachment", input, {
      transitFiles: transit(new ReadableStream({ cancel }), 150 * mib + 1),
    });
    expect(result.ok).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(0);
  });

  it.each([201, 400])("cancels stalled HTTP %i session bodies before any PUT", async (status) => {
    const cancelResponse = vi.fn();
    const cancelTransit = vi.fn();
    const controller = new AbortController();
    const stream = new ReadableStream({ cancel: cancelResponse });
    responses.push(new Response(stream, { status }));
    const promise = execute("add_attachment", input, {
      signal: controller.signal,
      transitFiles: transit(new ReadableStream({ cancel: cancelTransit }), 3 * mib),
    });
    await vi.waitFor(() => expect(stream.locked).toBe(true));
    controller.abort("user cancelled");
    expect(await promise).toMatchObject({ ok: false, error: { details: { status: 504 } } });
    expect(cancelResponse).toHaveBeenCalledOnce();
    expect(cancelTransit).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(1);
  });

  it("preserves a malformed session JSON error", async () => {
    responses.push(new Response("not json", { status: 201 }));
    expect(await execute("add_attachment", input, { transitFiles: transit("x", 3 * mib) })).toMatchObject({
      ok: false,
      error: { message: "Outlook create upload session returned invalid JSON", details: { status: 502 } },
    });
    expect(requests).toHaveLength(1);
  });

  it("aborts a stalled transit read without a final PUT", async () => {
    const cancel = vi.fn();
    const controller = new AbortController();
    responses.push(session());
    const promise = execute("add_attachment", input, {
      signal: controller.signal,
      transitFiles: transit(new ReadableStream({ cancel }), 3 * mib),
    });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    controller.abort();
    expect(await promise).toMatchObject({ ok: false });
    expect(cancel).toHaveBeenCalledOnce();
    expect(requests).toHaveLength(1);
  });
});

it("allows a read-only mailbox settings grant while preserving the write scope", () => {
  expect(provider.auth[0]).toMatchObject({
    scopes: expect.arrayContaining(["MailboxSettings.Read", "MailboxSettings.ReadWrite"]),
  });
  for (const [name, scope] of [
    ["get_mailbox_settings", "MailboxSettings.Read"],
    ["update_mailbox_settings", "MailboxSettings.ReadWrite"],
  ]) {
    expect(provider.actions.find((item) => item.name === name)).toMatchObject({
      requiredScopes: [scope],
      providerPermissions: [scope],
    });
  }
});

describe("Outlook master categories", () => {
  const root = "https://graph.microsoft.com/v1.0/me/outlook/masterCategories";
  it("uses the right ID, mutation shape, and scoped pagination URL", async () => {
    const category = { id: "c/1", displayName: "Project", color: "preset12" };
    const nextLink = root + "?$skip=1";
    responses.push(
      Response.json({ "value": [category], "@odata.nextLink": nextLink }),
      Response.json({ value: [] }),
      Response.json(category),
      Response.json(category, { status: 201 }),
      Response.json({ ...category, color: "preset24" }),
      new Response(null, { status: 204 }),
    );
    expect(await execute("list_categories", {})).toEqual({ ok: true, output: { categories: [category], nextLink } });
    expect(await execute("list_categories", { nextLink })).toEqual({
      ok: true,
      output: { categories: [], nextLink: null },
    });
    expect(await execute("get_category", { categoryId: category.id })).toEqual({ ok: true, output: category });
    const input = { displayName: category.displayName, color: category.color };
    expect(await execute("create_category", input)).toEqual({ ok: true, output: category });
    expect(await execute("update_category", { categoryId: category.id, color: "preset24" })).toMatchObject({
      ok: true,
      output: { color: "preset24" },
    });
    expect(await execute("delete_category", { categoryId: category.id })).toEqual({
      ok: true,
      output: { success: true },
    });
    const item = root + "/c%2F1";
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", root],
      ["GET", nextLink],
      ["GET", item],
      ["POST", root],
      ["PATCH", item],
      ["DELETE", item],
    ]);
    expect(await requests[3]!.json()).toEqual(input);
    expect(await requests[4]!.json()).toEqual({ color: "preset24" });
  });
  it("rejects renames, unknown colors and non-category links", async () => {
    for (const [action, input] of [
      ["update_category", { categoryId: "id", displayName: "rename", color: "preset2" }],
      ["create_category", { displayName: "name", color: "preset25" }],
      ["list_categories", { nextLink: "https://graph.microsoft.com/v1.0/me/messages" }],
      ["list_categories", { nextLink: "https://example.com/v1.0/me/outlook/masterCategories" }],
      ["delete_category", { categoryId: ".." }],
    ] as const)
      expect(await execute(action, input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(requests).toHaveLength(0);
  });
});

describe("Outlook inbox rules", () => {
  const root = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messageRules";
  const ruleId = "rule/+";
  const input = {
    displayName: "Development",
    isEnabled: false,
    sequence: 1,
    conditions: { fromAddresses: ["bot@example.org"], subjectContains: ["Review"] },
    exceptions: { sentToAddresses: ["ops@example.org"] },
    actions: { moveToFolder: "Folder1", assignCategories: ["Work"], stopProcessingRules: true },
  };
  const rule = {
    ...input,
    id: ruleId,
    conditions: { fromAddresses: [{ emailAddress: { address: "bot@example.org" } }], subjectContains: ["Review"] },
    exceptions: { sentToAddresses: [{ emailAddress: { address: "ops@example.org" } }] },
  };
  it("creates disabled rules, preserves native predicates on reads and keeps opaque links scoped", async () => {
    const nextLink = "https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messageRules?$skiptoken=x";
    responses.push(
      Response.json(rule, { status: 201 }),
      Response.json({ "value": [rule], "@odata.nextLink": nextLink }),
      Response.json({ value: [] }),
      Response.json(rule),
    );
    expect(await execute("create_inbox_rule", input)).toEqual({ ok: true, output: rule });
    expect(await execute("list_inbox_rules", {})).toEqual({ ok: true, output: { rules: [rule], nextLink } });
    expect(await execute("list_inbox_rules", { nextLink })).toEqual({
      ok: true,
      output: { rules: [], nextLink: null },
    });
    expect(await execute("get_inbox_rule", { ruleId })).toEqual({ ok: true, output: rule });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["POST", root],
      ["GET", root],
      ["GET", nextLink],
      ["GET", root + "/rule%2F%2B"],
    ]);
    expect(await requests[0]!.json()).toEqual({ ...input, conditions: rule.conditions, exceptions: rule.exceptions });
  });

  it("patches only requested fields and accepts inactive defaults returned by Graph", async () => {
    responses.push(
      Response.json({
        ...rule,
        actions: {
          ...rule.actions,
          delete: false,
          permanentDelete: false,
          forwardTo: [],
          redirectTo: [],
          forwardAsAttachmentTo: [],
        },
      }),
      Response.json({ ...rule, isEnabled: true }),
      new Response(null, { status: 204 }),
    );
    expect(await execute("update_inbox_rule", { ruleId, isEnabled: true })).toMatchObject({
      ok: true,
      output: { isEnabled: true },
    });
    expect(await execute("delete_inbox_rule", { ruleId })).toEqual({ ok: true, output: { success: true } });
    expect(requests.map((r) => r.method)).toEqual(["GET", "PATCH", "DELETE"]);
    expect(requests.every((r) => r.url === root + "/rule%2F%2B")).toBe(true);
    expect(await requests[1]!.json()).toEqual({ isEnabled: true });
  });

  it("accepts every advertised effect across the original rule and its complete replacement", async () => {
    const actions = { copyToFolder: "Folder2", markAsRead: true, markImportance: "high" };
    const effects = Object.keys({ ...rule.actions, ...actions });
    const update = provider.actions.find((item) => item.name === "update_inbox_rule")!;
    expect(update.inputSchema).toHaveProperty(
      "properties.actions.properties",
      Object.fromEntries(effects.map((key) => [key, expect.any(Object)])),
    );
    responses.push(Response.json(rule), Response.json({ ...rule, actions }));
    expect(await execute("update_inbox_rule", { ruleId, actions })).toMatchObject({ ok: true });
    expect(await requests[1]!.json()).toEqual({ actions });
  });

  it("only permits disabling existing rules with unsupported effects", async () => {
    for (const actions of [
      { delete: true },
      { permanentDelete: true },
      { forwardTo: [{}] },
      { redirectTo: [{}] },
      { forwardAsAttachmentTo: [{}] },
    ]) {
      responses.push(Response.json({ ...rule, actions }));
      expect(await execute("update_inbox_rule", { ruleId, isEnabled: true })).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
    expect(requests.every((r) => r.method === "GET")).toBe(true);
    responses.push(Response.json(rule));
    expect(await execute("update_inbox_rule", { ruleId, isEnabled: false })).toMatchObject({ ok: true });
    expect(requests.at(-1)?.method).toBe("PATCH");
    expect(await requests.at(-1)?.json()).toEqual({ isEnabled: false });
  });

  it("rejects unsupported actions, empty changes, blank conditions and unrelated links", async () => {
    for (const [name, data] of [
      ["create_inbox_rule", { ...input, actions: { forwardTo: ["other@example.org"] } }],
      ["create_inbox_rule", { ...input, conditions: {} }],
      ["create_inbox_rule", { ...input, conditions: { senderContains: [" "] } }],
      ["create_inbox_rule", { ...input, actions: { delete: true } }],
      ["update_inbox_rule", { ruleId, actions: { permanentDelete: true } }],
      ["update_inbox_rule", { ruleId }],
      ["list_inbox_rules", { nextLink: "https://graph.microsoft.com/v1.0/me/outlook/masterCategories" }],
    ] as const)
      expect(await execute(name, data)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(requests).toHaveLength(0);
  });
});
