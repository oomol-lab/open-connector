import type { ExecutionContext } from "../../core/types.ts";

import { Validator } from "@cfworker/json-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { defaultProviderJsonMaxResponseBytes } from "../provider-runtime.ts";
import { provider } from "./definition.ts";
import { executors } from "./executors.ts";

const context: ExecutionContext = {
  async getCredential() {
    return {
      authType: "oauth2",
      accessToken: "outlook-token",
      tokenType: "Bearer",
      profile: { accountId: "outlook-user", displayName: "Outlook User", grantedScopes: [] },
      metadata: {},
    };
  },
};

const base = "https://graph.microsoft.com/v1.0/me/";
const immutable = 'IdType="ImmutableId"';
const preferences = 'outlook.body-content-type="text", ' + immutable;
const requests: Request[] = [];
const replies: Response[] = [];

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(null);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(input, init));
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected Graph request");
    return reply;
  });
});

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
  requests.length = 0;
  replies.length = 0;
});

async function run(name: string, input: Record<string, unknown>) {
  const action = provider.actions.find((a) => a.name === name)!;
  const result = await executeAction(action, executors[`outlook.${name}`], input, context);
  if (result.ok) expect(new Validator(action.outputSchema).validate(result.output)).toMatchObject({ valid: true });
  return result;
}

describe("Outlook folder management", () => {
  it("gets a folder, lists its children and follows an opaque same-folder continuation", async () => {
    const nextLink = base + "mailFolders('A%2FB%3D')/childFolders?%24skiptoken=token%2Bvalue";
    const folder = { id: "A/B=", displayName: "Clients" };
    replies.push(
      Response.json(folder),
      Response.json({ "value": [folder], "@odata.nextLink": nextLink }),
      Response.json({ value: [] }),
    );
    const mailFolderId = folder.id;
    expect(await run("get_mail_folder", { mailFolderId, select: ["id", "displayName"] })).toEqual({
      ok: true,
      output: folder,
    });
    expect(requests[0]?.url).toBe(base + "mailFolders/A%2FB%3D?%24select=id%2CdisplayName");
    expect(await run("list_child_folders", { mailFolderId, top: 2, includeHiddenFolders: false })).toEqual({
      ok: true,
      output: { mailFolders: [folder], nextLink },
    });
    expect(requests[1]?.url).toBe(base + "mailFolders/A%2FB%3D/childFolders?includeHiddenFolders=false&%24top=2");
    expect(await run("list_child_folders", { mailFolderId, nextLink, top: 1 })).toEqual({
      ok: true,
      output: { mailFolders: [], nextLink: null },
    });
    expect(requests[2]?.url).toBe(nextLink);
  });

  it("creates root and nested folders and only sets hidden status at creation", async () => {
    const folder = { displayName: "Invoices" };
    replies.push(Response.json(folder, { status: 201 }), Response.json(folder, { status: 201 }));
    expect(await run("create_mail_folder", folder)).toEqual({ ok: true, output: folder });
    expect(await run("create_mail_folder", { ...folder, parentFolderId: "A/B", isHidden: false })).toEqual({
      ok: true,
      output: folder,
    });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["POST", base + "mailFolders"],
      ["POST", base + "mailFolders/A%2FB/childFolders"],
    ]);
    expect(await requests[0]?.json()).toEqual(folder);
    expect(await requests[1]?.json()).toEqual({ ...folder, isHidden: false });
  });

  it("renames, moves and deletes folders with distinct request bodies", async () => {
    const mailFolderId = "A/B";
    const url = base + "mailFolders/A%2FB";
    const folder = { id: mailFolderId, displayName: "New" };
    replies.push(Response.json(folder), Response.json(folder, { status: 201 }), new Response(null, { status: 204 }));
    expect(await run("update_mail_folder", { mailFolderId, displayName: "New" })).toEqual({ ok: true, output: folder });
    expect(await run("move_mail_folder", { mailFolderId, destinationId: "inbox" })).toEqual({
      ok: true,
      output: folder,
    });
    expect(await run("delete_mail_folder", { mailFolderId })).toEqual({ ok: true, output: { success: true } });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["PATCH", url],
      ["POST", url + "/move"],
      ["DELETE", url],
    ]);
    expect(await requests[0]?.json()).toEqual({ displayName: "New" });
    expect(await requests[1]?.json()).toEqual({ destinationId: "inbox" });
    expect(requests[2]?.body).toBeNull();
  });
});

describe("Outlook search and message management", () => {
  it("encodes KQL independently of the URL and preserves preferences across pages", async () => {
    const query = 'from:alex@example.com AND subject:"Q1 & Q2"';
    const nextLink = base + "mailFolders/inbox/messages?%24skiptoken=token%2Bvalue";
    const mailFolderId = "inbox";
    const options = { immutableId: true, bodyContentType: "text", mailFolderId };
    replies.push(Response.json({ "value": [{ id: "1" }], "@odata.nextLink": nextLink }), Response.json({ value: [] }));
    expect(await run("search_messages", { ...options, query, top: 5, select: ["id", "body"] })).toEqual({
      ok: true,
      output: { messages: [{ id: "1" }], nextLink, deltaLink: null },
    });
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe("/v1.0/me/mailFolders/inbox/messages");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      $search: JSON.stringify(query),
      $select: "id,body",
      $top: "5",
    });
    expect(await run("search_messages", { ...options, nextLink })).toEqual({
      ok: true,
      output: { messages: [], nextLink: null, deltaLink: null },
    });
    expect(requests[1]?.url).toBe(nextLink);
    expect(requests.map((r) => r.headers.get("prefer"))).toEqual([preferences, preferences]);
  });

  it("requests stable IDs on individual and delta reads only when selected", async () => {
    replies.push(Response.json({ id: "1" }), Response.json({ value: [] }), Response.json({ value: [] }));
    await run("get_message", { messageId: "1", immutableId: true, bodyContentType: "text" });
    await run("list_messages", {
      deltaLink: base + "mailFolders/inbox/messages/delta?%24deltatoken=next",
      immutableId: true,
    });
    await run("search_messages", { query: "invoice", immutableId: false });
    expect(requests.map((r) => r.headers.get("prefer"))).toEqual([preferences, immutable, null]);
    expect(requests[2]?.url).toBe(base + "messages?%24search=%22invoice%22");
  });

  it("forwards only the editable fields without losing false or empty arrays", async () => {
    const time = { dateTime: "2026-02-01T09:00:00", timeZone: "UTC" };
    const patch = {
      isRead: false,
      categories: [],
      inferenceClassification: "other",
      flag: { flagStatus: "flagged", startDateTime: time, dueDateTime: time },
    };
    const messageId = "A/B=";
    replies.push(Response.json({ id: "stable", ...patch }));
    expect(await run("update_message", { messageId, immutableId: true, ...patch })).toEqual({
      ok: true,
      output: { id: "stable", ...patch },
    });
    expect(requests[0]?.url).toBe(base + "messages/A%2FB%3D");
    expect(requests[0]?.method).toBe("PATCH");
    expect(requests[0]?.headers.get("prefer")).toBe(immutable);
    expect(await requests[0]?.json()).toEqual(patch);
  });

  it.each([
    ["copy_message", "copy", "inbox"],
    ["move_message", "move", "inbox"],
    ["archive_message", "move", "archive"],
  ])("uses the expected transfer operation and returned ID for %s", async (name, operation, destinationId) => {
    replies.push(Response.json({ id: "result" }, { status: 201 }));
    const input: Record<string, unknown> = { messageId: "A/B", immutableId: true };
    if (name !== "archive_message") input.destinationId = destinationId;
    expect(await run(name, input)).toEqual({ ok: true, output: { id: "result" } });
    expect(requests[0]?.url).toBe(base + "messages/A%2FB/" + operation);
    expect(requests[0]?.headers.get("prefer")).toBe(immutable);
    expect(await requests[0]?.json()).toEqual({ destinationId });
  });
});

describe("Outlook message batches", () => {
  it("requests only selected fields plus id and correlates unordered replies", async () => {
    replies.push(
      Response.json({
        responses: [
          { id: "2", status: 404, body: { error: { code: "ErrorItemNotFound", message: "private detail" } } },
          { id: "1", status: 200, body: { id: "stable", body: { content: "hi" } } },
        ],
      }),
    );
    expect(
      await run("batch_get_messages", {
        messageIds: ["A/B", "B"],
        select: ["body"],
        bodyContentType: "text",
        immutableId: true,
      }),
    ).toEqual({
      ok: true,
      output: {
        total: 2,
        succeeded: 1,
        failed: 1,
        unknown: 0,
        results: [
          { messageId: "A/B", outcome: "succeeded", status: 200, message: { id: "stable", body: { content: "hi" } } },
          { messageId: "B", outcome: "failed", status: 404, code: "ErrorItemNotFound" },
        ],
      },
    });
    expect(await requests[0]?.json()).toEqual({
      requests: [
        { id: "1", method: "GET", url: "/me/messages/A%2FB?%24select=id%2Cbody", headers: { Prefer: preferences } },
        { id: "2", method: "GET", url: "/me/messages/B?%24select=id%2Cbody", headers: { Prefer: preferences } },
      ],
    });
  });

  it("returns moved IDs but does not treat a missing ID or 5xx as confirmed failure", async () => {
    replies.push(
      Response.json({
        responses: [
          { id: "1", status: 201, body: { id: "new", bodyPreview: "not returned" } },
          { id: "2", status: 201, body: {} },
          { id: "3", status: 503, headers: { "Retry-After": "9" }, body: { error: { code: "Unavailable" } } },
          { id: "4", status: 429, headers: { "Retry-After": "60" } },
        ],
      }),
    );
    expect(
      await run("batch_move_messages", { messageIds: ["a", "b", "c", "d"], destinationId: "to", immutableId: true }),
    ).toEqual({
      ok: true,
      output: {
        total: 4,
        succeeded: 1,
        failed: 1,
        unknown: 2,
        results: [
          { messageId: "a", outcome: "succeeded", status: 201, newMessageId: "new" },
          { messageId: "b", outcome: "unknown", status: 201, code: "UnknownBatchResult" },
          { messageId: "c", outcome: "unknown", status: 503, code: "Unavailable", retryAfterSeconds: 9 },
          { messageId: "d", outcome: "failed", status: 429, retryAfterSeconds: 60 },
        ],
      },
    });
    const envelope = await requests[0]?.json();
    expect(envelope.requests[0]).toEqual({
      id: "1",
      method: "POST",
      url: "/me/messages/a/move",
      headers: { "Content-Type": "application/json", "Prefer": immutable },
      body: { destinationId: "to" },
    });
    expect(requests).toHaveLength(1);
  });

  it.each<[string, Record<string, unknown>]>([
    ["batch_move_messages", { destinationId: "inbox" }],
    ["batch_archive_messages", {}],
    ["batch_update_messages", { isRead: true }],
    ["batch_delete_messages", {}],
  ])("does not replay %s when the entire envelope is throttled", async (name, input) => {
    replies.push(new Response(null, { status: 429, headers: { "Retry-After": "0" } }));
    expect(await run(name, { ...input, messageIds: ["a"] })).toEqual({
      ok: true,
      output: {
        total: 1,
        succeeded: 0,
        failed: 0,
        unknown: 1,
        results: [{ messageId: "a", outcome: "unknown", code: "UnknownBatchResult", retryAfterSeconds: 0 }],
      },
    });
    expect(requests).toHaveLength(1);
  });

  it("keeps confirmed writes when a per-item retry receives an envelope 429", async () => {
    const messageIds = Array.from({ length: 11 }, (_, i) => String(i + 1));
    const responses = messageIds.slice(0, 9).map((id) => ({ id, status: 200 }));
    replies.push(
      Response.json({ responses: [...responses, { id: "10", status: 429, headers: { "Retry-After": "0" } }] }),
      new Response(null, { status: 429, headers: { "Retry-After": "3" } }),
    );
    expect(await run("batch_update_messages", { messageIds, isRead: true })).toMatchObject({
      ok: true,
      output: {
        total: 11,
        succeeded: 9,
        failed: 1,
        unknown: 1,
        results: expect.arrayContaining([
          { messageId: "10", outcome: "unknown", code: "UnknownBatchResult", retryAfterSeconds: 3 },
          { messageId: "11", outcome: "failed", code: "NotAttempted" },
        ]),
      },
    });
    expect(requests).toHaveLength(2);
    expect((await requests[1]?.json()).requests).toMatchObject([{ id: "10" }]);
  });

  it("archives into the same mailbox and reports the new ID", async () => {
    replies.push(Response.json({ responses: [{ id: "1", status: 201, body: { id: "after" } }] }));
    expect(await run("batch_archive_messages", { messageIds: ["before"] })).toMatchObject({
      ok: true,
      output: { results: [{ messageId: "before", newMessageId: "after" }] },
    });
    expect(await requests[0]?.json()).toEqual({
      requests: [
        {
          id: "1",
          method: "POST",
          url: "/me/messages/before/move",
          headers: { "Content-Type": "application/json" },
          body: { destinationId: "archive" },
        },
      ],
    });
  });

  it("uses the same update for every message and only returns compact results", async () => {
    replies.push(
      Response.json({
        responses: [
          { id: "1", status: 200, body: { id: "new1", bodyPreview: "private" } },
          { id: "2", status: 200, body: { id: "new2" } },
        ],
      }),
    );
    const patch = { isRead: false, categories: [] };
    expect(await run("batch_update_messages", { messageIds: ["a", "b"], immutableId: true, ...patch })).toMatchObject({
      ok: true,
      output: { succeeded: 2, results: [{ newMessageId: "new1" }, { newMessageId: "new2" }] },
    });
    expect(await requests[0]?.json()).toEqual({
      requests: ["a", "b"].map((id, i) => ({
        id: String(i + 1),
        method: "PATCH",
        url: "/me/messages/" + id,
        headers: { "Content-Type": "application/json", "Prefer": immutable },
        body: patch,
      })),
    });
  });

  it.each<[string, Record<string, unknown>, number]>([
    ["batch_move_messages", { destinationId: "inbox" }, 201],
    ["batch_archive_messages", {}, 201],
    ["batch_update_messages", { isRead: true }, 200],
  ])("limits full replies in %s to ten and never replays an oversized response", async (name, input, status) => {
    const messageIds = Array.from({ length: 21 }, (_, i) => String(i + 1));
    const responses = messageIds.slice(0, 10).map((id) => ({ id, status, body: { id } }));
    replies.push(
      Response.json({ responses }),
      new Response("{}", {
        headers: { "content-length": String(defaultProviderJsonMaxResponseBytes + 1) },
      }),
    );
    expect(await run(name, { ...input, messageIds })).toMatchObject({
      ok: true,
      output: {
        total: 21,
        succeeded: 10,
        unknown: 10,
        failed: 1,
        results: expect.arrayContaining([
          { messageId: "11", outcome: "unknown", code: "UnknownBatchResult" },
          { messageId: "21", outcome: "failed", code: "NotAttempted" },
        ]),
      },
    });
    expect(requests).toHaveLength(2);
    expect((await requests[0]?.json()).requests).toHaveLength(10);
    expect((await requests[1]?.json()).requests).toHaveLength(10);
  });

  it("keeps all twenty projected reads in one envelope", async () => {
    const messageIds = Array.from({ length: 20 }, (_, i) => String(i + 1));
    replies.push(Response.json({ responses: messageIds.map((id) => ({ id, status: 200, body: { id } })) }));
    expect(await run("batch_get_messages", { messageIds })).toMatchObject({ ok: true, output: { succeeded: 20 } });
    expect(requests).toHaveLength(1);
    expect((await requests[0]?.json()).requests).toHaveLength(20);
  });

  it("uses standard deletion, splitting at twenty and preserving all acknowledgements", async () => {
    const messageIds = Array.from({ length: 21 }, (_, i) => String(i + 1));
    const rows = messageIds.map((id) => ({ id, status: 204 }));
    replies.push(Response.json({ responses: rows.slice(0, 20) }), Response.json({ responses: rows.slice(20) }));
    expect(await run("batch_delete_messages", { messageIds })).toMatchObject({
      ok: true,
      output: { total: 21, succeeded: 21, failed: 0, unknown: 0 },
    });
    expect(requests).toHaveLength(2);
    expect(await requests[1]?.json()).toEqual({ requests: [{ id: "21", method: "DELETE", url: "/me/messages/21" }] });
  });
});

describe("Outlook management validation", () => {
  it.each<[string, Record<string, unknown>]>([
    ["list_child_folders", { mailFolderId: "inbox", nextLink: base + "mailFolders/other/childFolders" }],
    ["list_child_folders", { mailFolderId: "inbox", nextLink: base + "mailFolders('inbox')/messages" }],
    ["list_child_folders", { mailFolderId: "inbox", nextLink: base + "mailFolders/%ZZ/childFolders" }],
    ["search_messages", { mailFolderId: "inbox", nextLink: base + "mailFolders/other/messages" }],
    ["search_messages", { nextLink: base + "mailFolders/inbox/messages/delta" }],
    ["search_messages", { query: "hello", nextLink: base + "messages" }],
    ["search_messages", { query: "  " }],
    ["search_messages", { query: "hello", filter: "isRead eq false" }],
    ["create_mail_folder", { displayName: "  " }],
    ["update_mail_folder", { mailFolderId: "inbox", displayName: "Archive", isHidden: true }],
    ["delete_mail_folder", { mailFolderId: ".." }],
    ["update_message", { messageId: "1", immutableId: true }],
    [
      "update_message",
      {
        messageId: "1",
        flag: { flagStatus: "flagged", dueDateTime: { dateTime: "2026-06-01T00:00:00", timeZone: "UTC" } },
      },
    ],
    ["batch_update_messages", { messageIds: ["1"], immutableId: true }],
    ["batch_get_messages", { messageIds: Array.from({ length: 21 }, (_, i) => String(i)) }],
    ["batch_delete_messages", { messageIds: Array.from({ length: 501 }, (_, i) => String(i)) }],
    ["batch_move_messages", { messageIds: ["a", "a"], destinationId: "inbox" }],
    ["batch_archive_messages", { messageIds: ["a", ".."] }],
  ])("rejects invalid %s input before dispatch", async (name, input) => {
    expect(await run(name, input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(requests).toHaveLength(0);
  });

  it("uses existing Graph permissions and flags both delete actions as destructive", () => {
    for (const name of ["delete_mail_folder", "batch_delete_messages"]) {
      expect(provider.actions.find((a) => a.name === name)).toMatchObject({
        operationType: "destructive",
        requiredScopes: ["Mail.ReadWrite"],
        providerPermissions: ["Mail.ReadWrite"],
      });
    }
    for (const name of ["list_child_folders", "get_mail_folder", "batch_get_messages", "search_messages"]) {
      expect(provider.actions.find((a) => a.name === name)).toMatchObject({
        operationType: "read",
        providerPermissions: ["Mail.Read"],
      });
    }
  });
});
