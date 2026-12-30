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
