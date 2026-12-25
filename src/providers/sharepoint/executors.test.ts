import type { ExecutionContext, ResolvedCredential, TransitFileStore } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { provider } from "./definition.ts";
import { credentialValidators, executors } from "./executors.ts";

interface CapturedRequest {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  bytes?: Uint8Array;
}

const credential: Extract<ResolvedCredential, { authType: "oauth2" }> = {
  authType: "oauth2",
  accessToken: "sharepoint-access-token",
  tokenType: "Bearer",
  profile: { accountId: "sharepoint:test", displayName: "SharePoint test", grantedScopes: [] },
  metadata: {},
};
const siteId = "contoso.sharepoint.com,2c712604-1370-44e7-a1f5-426573fda80a,2d2244c3-251a-49ea-93a8-39e1c3a060fe";
const chunkBytes = 10 * 1024 * 1024;
const schemaRefusal = "does not match the action schema";

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(null);
});

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
});

describe("SharePoint site URLs", () => {
  it.each([
    ["https://contoso.sharepoint.com", "contoso.sharepoint.com"],
    ["https://contoso.sharepoint.com/sites/marketing", "contoso.sharepoint.com:/sites/marketing"],
    ["https://Contoso.sharepoint.com/teams/a%20b/?web=1#top", "contoso.sharepoint.com:/teams/a%20b"],
    ["https://contoso.sharepoint.com/sites/marketing/emea", "contoso.sharepoint.com:/sites/marketing/emea"],
    ["https://contoso.sharepoint.com/sites/marketing/SitePages/Home.aspx", "contoso.sharepoint.com:/sites/marketing"],
    [
      "https://contoso.sharepoint.com/sites/marketing/Shared%20Documents/Forms/AllItems.aspx",
      "contoso.sharepoint.com:/sites/marketing",
    ],
    ["https://contoso.sharepoint.com/SitePages/Home.aspx", "contoso.sharepoint.com"],
    ["https://contoso.sharepoint.com/sites/documents", "contoso.sharepoint.com:/sites/documents"],
    ["https://contoso.sharepoint.com/sites/Forms/SitePages/Home.aspx", "contoso.sharepoint.com:/sites/Forms"],
    ["https://contoso.sharepoint.com/teams/lists", "contoso.sharepoint.com:/teams/lists"],
  ])("addresses %s through Microsoft Graph only", async (siteUrl, address) => {
    const requests = stubResponses([Response.json({ id: siteId })]);

    expect(await run("get_site", { siteUrl })).toMatchObject({ ok: true, output: { id: siteId } });
    expect(requests.map(({ url }) => url.href)).toEqual([`https://graph.microsoft.com/v1.0/sites/${address}`]);
  });

  it.each([
    "http://contoso.sharepoint.com/sites/marketing",
    "https://contoso.sharepoint.com.example.com/sites/marketing",
    "https://sharepoint.com/sites/marketing",
    "https://user@contoso.sharepoint.com/sites/marketing",
    "https://contoso.sharepoint.com:8443/sites/marketing",
    "https://contoso.sharepoint.com/sites/a%2F..%2F..%2Fme",
    "https://contoso.sharepoint.com/sites/a%5Cb",
    "https://contoso.sharepoint.com/:w:/s/marketing/token",
  ])("refuses %s before any request", async (siteUrl) => {
    await expectRefusedWithoutRequest("get_site", { siteUrl }, /^siteUrl (must|is)/);
  });

  it("keeps the composite site ID readable in the path", async () => {
    const requests = stubResponses([Response.json({ value: [{ id: "library-1" }] })]);

    expect(await run("list_document_libraries", { siteId, top: 5 })).toEqual({
      ok: true,
      output: { libraries: [{ id: "library-1" }], nextLink: null },
    });
    expect(requests[0]?.url.href).toBe(`https://graph.microsoft.com/v1.0/sites/${siteId}/drives?%24top=5`);
  });
});

describe("SharePoint sharing URLs", () => {
  it("sends the link as an encoded token instead of opening it", async () => {
    const sharingUrl = "https://contoso.sharepoint.com/:w:/s/marketing/Ab?e=x~é";
    const requests = stubResponses([Response.json({ id: "item-1", name: "plan.docx" })]);

    expect(await run("get_item", { sharingUrl })).toMatchObject({ ok: true, output: { id: "item-1" } });
    const [, token, tail] = requests[0]!.url.pathname.match(/^\/v1\.0\/shares\/u!([\w-]+)\/(driveItem)$/)!;
    expect(tail).toBe("driveItem");
    expect(Buffer.from(token!, "base64url").toString("utf8")).toBe(new URL(sharingUrl).href);
    expect(requests[0]?.url.origin).toBe("https://graph.microsoft.com");
    expect(requests[0]?.headers.get("prefer")).toBe("redeemSharingLinkIfNecessary");
  });

  it("refuses links outside SharePoint", async () => {
    await expectRefusedWithoutRequest("get_item", { sharingUrl: "https://example.com/file" }, /^sharingUrl must/);
  });
});

describe("SharePoint path guard", () => {
  it.each([
    ["get_item", { driveId: "drive-1", itemPath: "/../../me/messages" }],
    ["get_item", { driveId: "drive-1", itemPath: "/a/./b" }],
    ["get_item", { driveId: "drive-1", itemPath: "/a\\..\\b" }],
    ["get_item", { driveId: "..", itemId: "item-1" }],
    ["get_item", { driveId: "a/../../me", itemId: "item-1" }],
    ["get_item", { driveId: "drive-1", itemId: "item-1", itemPath: "/a" }],
    ["get_item", { driveId: "drive-1" }],
    ["list_folder_children", { driveId: "drive-1", folderPath: "/../secret" }],
    ["create_folder", { driveId: "drive-1", parentPath: "/..", name: "new" }],
    ["upload_file", { driveId: "drive-1", name: "a/b.txt", text: "hi" }],
    ["upload_file", { driveId: "drive-1", name: "..", text: "hi" }],
    ["get_list_item", { siteId: "root", listId: "..", itemId: "1" }],
    ["list_table_rows", { driveId: "drive-1", itemId: "item-1", table: "../../.." }],
    ["update_range", { driveId: "drive-1", itemId: "item-1", worksheet: "../..", address: "A1", values: [[1]] }],
    ["add_table_rows", { driveId: "drive-1", itemId: "item-1", table: "../..", rows: [[1]] }],
  ])("refuses %s with %j before any request", async (name, input) => {
    await expectRefusedWithoutRequest(name, input, /must not contain|not both|is required/);
  });

  it("encodes names that only look like path syntax", async () => {
    const requests = stubResponses([Response.json({ id: "item-1" })]);

    await run("get_item", { driveId: "b!drive", itemPath: "/Q1 #1/..env" });

    expect(requests[0]?.url.pathname).toBe("/v1.0/drives/b!drive/root:/Q1%20%231/..env:");
  });
});

describe("SharePoint nextLink guard", () => {
  it.each([
    ["search_sites", { query: "plan" }, "sites?$skiptoken=x"],
    ["list_followed_sites", {}, "users/user-1/followedSites?$skiptoken=x"],
    ["list_folder_children", { driveId: "d" }, "drives/d/root/children?$skiptoken=x"],
    ["list_folder_children", { driveId: "d" }, "drives('d')/items('i')/children?$skiptoken=x"],
    ["list_folder_children", { driveId: "d" }, "drives/d/root:/a%20b/c:/children?$skiptoken=x"],
    ["search_files", { driveId: "d", query: "a/b" }, "drives/d/root/search(q='a%2Fb')?$skiptoken=x"],
    ["list_list_items", { siteId, listId: "l" }, `sites/${siteId}/lists/l/items?$skiptoken=x`],
  ])("follows a page link of %s without repeating the query", async (name, input, target) => {
    const nextLink = `https://graph.microsoft.com/v1.0/${target}`;
    const requests = stubResponses([Response.json({ value: [] })]);

    expect(await run(name, { ...input, nextLink })).toMatchObject({ ok: true });
    expect(requests[0]?.url.href).toBe(new URL(nextLink).href);
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer sharepoint-access-token");
  });

  it.each([
    "https://example.com/v1.0/drives/d/root/children",
    "http://graph.microsoft.com/v1.0/drives/d/root/children",
    "https://graph.microsoft.com/beta/drives/d/root/children",
    "https://graph.microsoft.com/v1.0/me/messages",
    "https://graph.microsoft.com/v1.0/sites/s/drives",
    "https://graph.microsoft.com/v1.0/drives/d/root/..%2F..%2Fme/children",
    "https://graph.microsoft.com/v1.0/drives/d%2Fitems%2Fi/root/children",
  ])("refuses %s for folder children", async (nextLink) => {
    await expectRefusedWithoutRequest(
      "list_folder_children",
      { driveId: "d", nextLink },
      /nextLink|Microsoft Graph URL/,
    );
  });
});

describe("SharePoint file search", () => {
  it("searches one library through its drive and pages by link", async () => {
    const nextLink = "https://graph.microsoft.com/v1.0/drives/d/root/search(q='x')?$skiptoken=x";
    const requests = stubResponses([Response.json({ "value": [{ id: "item-1" }], "@odata.nextLink": nextLink })]);

    expect(await run("search_files", { driveId: "d", query: "Ada's plan", top: 5 })).toEqual({
      ok: true,
      output: { items: [{ id: "item-1" }], nextLink, nextOffset: null },
    });
    expect(decodeURIComponent(requests[0]!.url.pathname)).toBe("/v1.0/drives/d/root/search(q='Ada''s plan')");
    expect(requests[0]?.url.searchParams.get("$top")).toBe("5");
  });

  it("searches everything through Microsoft Search and pages by offset", async () => {
    const requests = stubResponses([
      Response.json({
        value: [
          {
            hitsContainers: [
              {
                moreResultsAvailable: true,
                hits: [
                  { hitId: "item-1", summary: "the <c0>plan</c0>", resource: { name: "plan.docx" } },
                  { hitId: "hit-2", resource: { id: "item-2", name: "plan.xlsx" } },
                ],
              },
            ],
          },
        ],
      }),
    ]);

    expect(await run("search_files", { query: "plan", offset: 20, top: 2 })).toEqual({
      ok: true,
      output: {
        items: [
          { id: "item-1", name: "plan.docx", summary: "the <c0>plan</c0>" },
          { id: "item-2", name: "plan.xlsx", summary: undefined },
        ],
        nextLink: null,
        nextOffset: 22,
      },
    });
    expect(requests[0]).toMatchObject({
      method: "POST",
      body: { requests: [{ entityTypes: ["driveItem"], query: { queryString: "plan" }, from: 20, size: 2 }] },
    });
    expect(requests[0]?.url.pathname).toBe("/v1.0/search/query");
  });

  it("reports no further page when Microsoft Search finds nothing", async () => {
    stubResponses([Response.json({ value: [{ hitsContainers: [{ total: 0, moreResultsAvailable: false }] }] })]);

    expect(await run("search_files", { query: "nothing" })).toEqual({
      ok: true,
      output: { items: [], nextLink: null, nextOffset: null },
    });
  });

  it.each([
    { query: "x", nextLink: "https://graph.microsoft.com/v1.0/drives/d/root/search(q='x')" },
    { query: "x", driveId: "d", offset: 5 },
  ])("refuses the paging input of the other search: %j", async (input) => {
    await expectRefusedWithoutRequest("search_files", input, /only applies/);
  });
});

describe("SharePoint downloads", () => {
  it("follows the storage redirect without the access token", async () => {
    const requests = stubResponses([
      Response.json({ id: "item-1", name: "plan.docx", size: 3, file: { mimeType: "application/msword" } }),
      new Response(null, { status: 302, headers: { location: "https://contoso.sharepoint.com/download?tempauth=x" } }),
      new Response("abc"),
    ]);
    const store = createTransitStore(10);

    expect(await run("download_file", { driveId: "d", itemPath: "/plan.docx" }, store)).toMatchObject({
      ok: true,
      output: { fileId: "item-1", name: "plan.docx", mimeType: "application/msword", sizeBytes: 3 },
    });
    expect(requests[1]?.url.pathname).toBe("/v1.0/drives/d/root:/plan.docx:/content");
    expect(requests[2]?.headers.get("authorization")).toBeNull();
  });

  it("names a converted download after its new format", async () => {
    const requests = stubResponses([
      Response.json({ id: "item-1", name: "plan.v2.docx", size: 99, file: { mimeType: "application/msword" } }),
      new Response("pdf"),
    ]);

    expect(
      await run("download_file", { driveId: "d", itemId: "item-1", format: "pdf" }, createTransitStore(10)),
    ).toMatchObject({ ok: true, output: { name: "plan.v2.pdf", mimeType: "application/pdf" } });
    expect(requests[1]?.url.searchParams.get("format")).toBe("pdf");
  });

  it("stops at the metadata of a folder or an oversized file", async () => {
    const requests = stubResponses([
      Response.json({ id: "folder-1", name: "Plans", folder: {} }),
      Response.json({ id: "item-1", name: "big.bin", size: 11, file: {} }),
    ]);
    const store = createTransitStore(10);

    expect(await run("download_file", { driveId: "d", itemId: "folder-1" }, store)).toMatchObject({ ok: false });
    expect(await run("download_file", { driveId: "d", itemId: "item-1" }, store)).toMatchObject({
      ok: false,
      error: { details: { status: 413 } },
    });
    expect(requests).toHaveLength(2);
  });
});

describe("SharePoint uploads", () => {
  const uploadUrl = "https://contoso.sharepoint.com/upload?guid=x";

  it("sends ordered chunks to the session without the access token", async () => {
    const requests = stubResponses([
      Response.json({ uploadUrl }),
      Response.json({ nextExpectedRanges: [`${chunkBytes}-`] }, { status: 202 }),
      Response.json({ id: "item-1", name: "big.bin" }, { status: 201 }),
    ]);
    const store = createTransitStore(chunkBytes * 2, new File([new Uint8Array(chunkBytes + 5)], "big.bin"));

    expect(
      await run("upload_file", { driveId: "d", folderPath: "/Plans", file: { fileId: "transit-1" } }, store),
    ).toMatchObject({ ok: true, output: { id: "item-1" } });
    expect(requests[0]?.url.pathname).toBe("/v1.0/drives/d/root:/Plans/big.bin:/createUploadSession");
    expect(requests[0]?.body).toEqual({
      item: { "@microsoft.graph.conflictBehavior": "fail", "name": "big.bin" },
    });
    expect(requests.slice(1).map(({ headers }) => headers.get("content-range"))).toEqual([
      `bytes 0-${chunkBytes - 1}/${chunkBytes + 5}`,
      `bytes ${chunkBytes}-${chunkBytes + 4}/${chunkBytes + 5}`,
    ]);
    expect(requests.slice(1).map(({ headers }) => headers.get("authorization"))).toEqual([null, null]);
  });

  it.each([
    [429, "rate_limited"],
    [503, "provider_error"],
  ])("reports a %i chunk with its retry delay and does not resend it", async (status, code) => {
    const requests = stubResponses([
      Response.json({ uploadUrl }),
      Response.json({ error: { message: "Slow down" } }, { status, headers: { "retry-after": "17" } }),
    ]);

    expect(await run("upload_file", { driveId: "d", name: "a.txt", text: "hi" })).toMatchObject({
      ok: false,
      error: { code, message: "Slow down", details: { status, details: { retryAfterSeconds: 17 } } },
    });
    expect(requests).toHaveLength(2);
  });

  it("stops when the session does not move on", async () => {
    stubResponses([Response.json({ uploadUrl }), Response.json({ nextExpectedRanges: ["0-"] }, { status: 202 })]);

    expect(await run("upload_file", { driveId: "d", name: "a.txt", text: "hi" })).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "SharePoint upload made no progress" },
    });
  });

  it("uploads inline Base64 content byte for byte", async () => {
    const requests = stubResponses([
      Response.json({ uploadUrl }),
      Response.json({ id: "item-1", name: "a.bin" }, { status: 201 }),
    ]);

    await run("upload_file", { driveId: "d", name: "a.bin", contentBase64: "AP+AQQ==" });

    expect(requests[1]?.headers.get("content-range")).toBe("bytes 0-3/4");
    expect(requests[1]?.bytes).toEqual(Uint8Array.from([0, 255, 128, 65]));
  });

  it("refuses inline content that is not Base64", async () => {
    await expectRefusedWithoutRequest(
      "upload_file",
      { driveId: "d", name: "a.bin", contentBase64: "not base64!" },
      /^contentBase64 must be valid base64/,
    );
  });

  it("creates an empty file without an upload session", async () => {
    const requests = stubResponses([Response.json({ id: "item-1" }, { status: 201 })]);

    await run("upload_file", { driveId: "d", folderItemId: "folder-1", name: "empty.txt", text: "" });

    expect(requests[0]?.url.pathname).toBe("/v1.0/drives/d/items/folder-1/children");
    expect(requests[0]?.body).toEqual({
      "name": "empty.txt",
      "file": {},
      "@microsoft.graph.conflictBehavior": "fail",
    });
  });

  it("offers no way to replace a file", async () => {
    await expectRefusedWithoutRequest(
      "upload_file",
      {
        driveId: "d",
        name: "a.txt",
        text: "hi",
        conflictBehavior: "replace",
      },
      schemaRefusal,
    );
  });
});

describe("SharePoint file replacement", () => {
  const uploadUrl = "https://contoso.sharepoint.com/upload?guid=x";

  it("overwrites the resolved file by ID, guarded by its eTag", async () => {
    const requests = stubResponses([
      Response.json({ id: "item-1", file: {} }),
      Response.json({ uploadUrl }),
      Response.json({ id: "item-1", name: "plan.md" }),
    ]);

    expect(
      await run("replace_file", { driveId: "d", itemPath: "/Plans/plan.md", text: "new", ifMatch: '"etag,1"' }),
    ).toEqual({ ok: true, output: { id: "item-1", name: "plan.md" } });
    expect(requests.map(({ method, url }) => [method, url.pathname])).toEqual([
      ["GET", "/v1.0/drives/d/root:/Plans/plan.md:"],
      ["POST", "/v1.0/drives/d/items/item-1/createUploadSession"],
      ["PUT", "/upload"],
    ]);
    expect(requests[1]?.body).toEqual({ item: { "@microsoft.graph.conflictBehavior": "replace" } });
    expect(requests[1]?.headers.get("if-match")).toBe('"etag,1"');
    expect(requests[2]?.headers.get("authorization")).toBeNull();
  });

  it("takes the content of a transit file and leaves the name alone", async () => {
    const requests = stubResponses([
      Response.json({ id: "item-1", file: {} }),
      Response.json({ uploadUrl }),
      Response.json({ id: "item-1" }),
    ]);
    const store = createTransitStore(10, new File(["abc"], "other.bin"));

    await run("replace_file", { driveId: "d", itemId: "item-1", file: { fileId: "transit-1" } }, store);

    expect(requests[1]?.body).toEqual({ item: { "@microsoft.graph.conflictBehavior": "replace" } });
    expect(requests[1]?.headers.get("if-match")).toBeNull();
    expect(requests[2]?.headers.get("content-range")).toBe("bytes 0-2/3");
  });

  it.each([
    ["a missing file", Response.json({ error: { message: "Item not found" } }, { status: 404 }), "Item not found"],
    ["a folder", Response.json({ id: "folder-1", folder: {} }), "Only files can be replaced, not folders"],
  ])("stops at %s without opening a session", async (_case, response, message) => {
    const requests = stubResponses([response]);

    expect(await run("replace_file", { driveId: "d", itemPath: "/plan.md", text: "new" })).toMatchObject({
      ok: false,
      error: { message },
    });
    expect(requests).toHaveLength(1);
  });

  it("reports a changed file and sends no content", async () => {
    const requests = stubResponses([
      Response.json({ id: "item-1", file: {} }),
      Response.json({ error: { message: "ETag does not match" } }, { status: 412 }),
    ]);

    expect(await run("replace_file", { driveId: "d", itemId: "item-1", text: "new", ifMatch: '"old"' })).toMatchObject({
      ok: false,
      error: { message: "ETag does not match", details: { status: 412 } },
    });
    expect(requests).toHaveLength(2);
  });

  it("refuses to empty a file", async () => {
    const requests = stubResponses([]);
    const store = createTransitStore(10, new File([], "empty.txt"));

    expect(
      await run("replace_file", { driveId: "d", itemId: "item-1", file: { fileId: "transit-1" } }, store),
    ).toMatchObject({ ok: false, error: { message: "The new content must not be empty" } });
    expect(requests).toHaveLength(0);
  });
});

describe("SharePoint sharing links", () => {
  it("requires the scope to be chosen", async () => {
    await expectRefusedWithoutRequest(
      "create_sharing_link",
      { driveId: "d", itemId: "item-1", type: "view" },
      schemaRefusal,
    );
  });

  it.each(["organization", "users", "anonymous"])("passes the %s scope on unchanged", async (scope) => {
    const requests = stubResponses([Response.json({ id: "permission-1", link: { scope } })]);

    expect(await run("create_sharing_link", { driveId: "d", itemId: "item-1", type: "view", scope })).toMatchObject({
      ok: true,
    });
    expect(requests[0]?.url.pathname).toBe("/v1.0/drives/d/items/item-1/createLink");
    expect(requests[0]?.body).toEqual({ type: "view", scope });
  });
});

describe("SharePoint list creation", () => {
  it("creates a generic list from a title alone", async () => {
    const requests = stubResponses([Response.json({ id: "list-1" }, { status: 201 })]);

    expect(await run("create_list", { siteId: "root", displayName: "Books" })).toMatchObject({ ok: true });
    expect(requests[0]?.url.pathname).toBe("/v1.0/sites/root/lists");
    expect(requests[0]?.body).toEqual({ displayName: "Books", list: { template: "genericList" } });
  });

  it("describes each column by its type", async () => {
    const requests = stubResponses([Response.json({ id: "list-1" }, { status: 201 })]);

    await run("create_list", {
      siteId: "root",
      displayName: "Risks",
      description: "Open risks",
      template: "announcements",
      columns: [
        { name: "Notes", type: "text" },
        { name: "Score", type: "number", required: true },
        { name: "Status", displayName: "Current status", type: "choice", choices: ["Open", "Closed"] },
        { name: "Due", type: "dateTime" },
        { name: "Blocked", type: "boolean" },
        { name: "Owner", type: "personOrGroup" },
      ],
    });

    expect(requests[0]?.body).toEqual({
      displayName: "Risks",
      description: "Open risks",
      list: { template: "announcements" },
      columns: [
        { name: "Notes", text: {} },
        { name: "Score", required: true, number: {} },
        { name: "Status", displayName: "Current status", choice: { choices: ["Open", "Closed"] } },
        { name: "Due", dateTime: { format: "dateTime" } },
        { name: "Blocked", boolean: {} },
        { name: "Owner", personOrGroup: {} },
      ],
    });
  });

  it.each([
    { name: "Status", type: "choice" },
    { name: "Notes", type: "text", choices: ["a"] },
  ])("refuses choices that do not fit the column: %j", async (column) => {
    await expectRefusedWithoutRequest(
      "create_list",
      { siteId: "root", displayName: "Risks", columns: [column] },
      /choices is required/,
    );
  });
});

describe("SharePoint account", () => {
  const user = { id: "user-1", displayName: "Ada", mail: null, userPrincipalName: "ada@contoso.com" };

  it("returns the signed-in user", async () => {
    const requests = stubResponses([Response.json({ "@odata.context": "x", ...user })]);

    expect(await run("get_current_user", {})).toEqual({ ok: true, output: user });
    expect(requests[0]?.url.pathname).toBe("/v1.0/me");
  });

  it("labels the connection with the sign-in name when there is no mail", async () => {
    stubResponses([Response.json(user)]);

    expect(await credentialValidators.oauth2!(credential, { fetcher: fetch })).toEqual({
      profile: { accountId: "user-1", displayName: "ada@contoso.com" },
      metadata: { currentAccount: user },
    });
  });
});

describe("SharePoint list items", () => {
  it("expands the chosen fields and filters", async () => {
    const requests = stubResponses([Response.json({ value: [{ id: "1", fields: { Title: "A", Status: "Open" } }] })]);

    expect(
      await run("list_list_items", {
        siteId: "root",
        listId: "Project risks",
        fields: ["Title", "Status"],
        filter: "fields/Status eq 'Open'",
        allowUnindexedFilter: true,
      }),
    ).toMatchObject({ ok: true, output: { items: [{ id: "1" }], nextLink: null } });
    expect(requests[0]?.url.pathname).toBe("/v1.0/sites/root/lists/Project%20risks/items");
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({
      expand: "fields(select=Title,Status)",
      $filter: "fields/Status eq 'Open'",
    });
    expect(requests[0]?.headers.get("prefer")).toBe("HonorNonIndexedQueriesWarningMayFailRandomly");
  });

  it("refuses a field name that would change the query", async () => {
    await expectRefusedWithoutRequest(
      "list_list_items",
      { siteId: "root", listId: "l", fields: ["Title)&$top=1"] },
      schemaRefusal,
    );
  });

  it("rejects empty field sets before creating or updating an item", async () => {
    await expectRefusedWithoutRequest("create_list_item", { siteId, listId: "list", fields: {} }, schemaRefusal);
    await expectRefusedWithoutRequest(
      "update_list_item",
      { siteId, listId: "list", itemId: "1", fields: {} },
      schemaRefusal,
    );
  });

  it("wraps values on create and sends them bare on update", async () => {
    const requests = stubResponses([
      Response.json({ id: "7", fields: { Title: "A" } }, { status: 201 }),
      Response.json({ Title: "B" }),
    ]);

    await run("create_list_item", { siteId: "root", listId: "l", fields: { Title: "A" } });
    const updated = await run("update_list_item", {
      siteId: "root",
      listId: "l",
      itemId: "7",
      fields: { Title: "B" },
      ifMatch: '"etag,1"',
    });

    expect(requests.map(({ method, url, body }) => [method, url.pathname, body])).toEqual([
      ["POST", "/v1.0/sites/root/lists/l/items", { fields: { Title: "A" } }],
      ["PATCH", "/v1.0/sites/root/lists/l/items/7/fields", { Title: "B" }],
    ]);
    expect(requests[1]?.headers.get("if-match")).toBe('"etag,1"');
    expect(updated).toEqual({ ok: true, output: { itemId: "7", fields: { Title: "B" } } });
  });
});

describe("SharePoint workbooks", () => {
  const workbook = { driveId: "b!drive-1", itemId: "01BOOK" };

  it("pages table rows by offset until a short page", async () => {
    const requests = stubResponses([
      Response.json({ value: [{ index: 4 }, { index: 5 }] }),
      Response.json({ value: [{ index: 6 }] }),
    ]);
    const input = { driveId: "d", itemId: "book", table: "Sales 2026", top: 2 };

    expect(await run("list_table_rows", { ...input, skip: 4 })).toMatchObject({ output: { nextSkip: 6 } });
    expect(await run("list_table_rows", { ...input, skip: 6 })).toMatchObject({ output: { nextSkip: null } });
    expect(requests[0]?.url.pathname).toBe("/v1.0/drives/d/items/book/workbook/tables/Sales%202026/rows");
    expect(Object.fromEntries(requests[0]!.url.searchParams)).toEqual({ $top: "2", $skip: "4" });
  });

  it("changes only the addressed cells of a workbook in a library", async () => {
    const updated = { address: "'Bob''s Budget #1'!B4:C5", values: [[1200, "x"]] };
    const requests = stubResponses([Response.json(updated)]);

    const result = await run("update_range", {
      driveId: "b!drive-1",
      itemId: "01BOOK",
      worksheet: "Bob's Budget #1",
      address: "B4:C5",
      values: [
        [1200, null],
        ["", true],
      ],
      formulas: [
        [null, "=B4*2"],
        [null, null],
      ],
    });

    expect(result).toEqual({ ok: true, output: updated });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PATCH");
    expect(requests[0]?.url.href).toBe(
      "https://graph.microsoft.com/v1.0/drives/b!drive-1/items/01BOOK/workbook/worksheets/Bob's%20Budget%20%231/range(address='B4:C5')",
    );
    expect(requests[0]?.body).toEqual({
      values: [
        [1200, null],
        ["", true],
      ],
      formulas: [
        [null, "=B4*2"],
        [null, null],
      ],
    });
  });

  it.each([
    ["b4", 1, 1],
    ["Z1:AB2", 2, 3],
    ["C3:A1", 3, 3],
  ])("accepts cells that fill %s and leaves out what was not given", async (address, rowCount, columnCount) => {
    const values = Array.from({ length: rowCount }, () => Array.from({ length: columnCount }, () => 1));
    const requests = stubResponses([Response.json({ address })]);

    expect(await run("update_range", { ...workbook, worksheet: "Budget", address, values })).toMatchObject({
      ok: true,
    });
    expect(requests[0]?.body).toEqual({ values });
  });

  it.each([
    // Microsoft Graph would copy the single value into all six cells.
    [{ address: "A1:B3", values: [[0]] }, "values has 1 rows of 1 cells, but A1:B3 has 3 rows of 2"],
    [{ address: "B4", formulas: [["=A1", "=A2"]] }, "formulas has 1 rows of 2 cells, but B4 has 1 rows of 1"],
    [{ address: "A1:B2", values: [[1, 2], [3]] }, "same number of cells in every row"],
    [{ address: "B4", values: [] }, schemaRefusal],
    [{ address: "B4" }, schemaRefusal],
    [{ address: "B:B", values: [[1]] }, schemaRefusal],
    [{ address: "Budget!B4", values: [[1]] }, schemaRefusal],
    [{ address: "B4')/clear", values: [[1]] }, schemaRefusal],
    [{ address: "B4", values: [[{ nested: true }]] }, schemaRefusal],
  ])("refuses the range update %j before any request", async (input, message) => {
    await expectRefusedWithoutRequest(
      "update_range",
      { ...workbook, worksheet: "Budget", ...input },
      new RegExp(message),
    );
  });

  it("adds all rows to the end of a table in one request", async () => {
    const rows = [
      ["2026-04-01", "Pens", 12],
      ["2026-04-02", "Paper", null],
    ];
    const requests = stubResponses([Response.json({ index: 7, values: rows }, { status: 201 })]);

    expect(await run("add_table_rows", { ...workbook, table: "Orders", rows })).toEqual({
      ok: true,
      output: { index: 7, values: rows },
    });
    expect(requests.map(({ method, url, body }) => [method, url.pathname, body])).toEqual([
      ["POST", "/v1.0/drives/b!drive-1/items/01BOOK/workbook/tables/Orders/rows", { values: rows }],
    ]);
  });

  it.each([
    [{ rows: [["a", "b"], ["c"]] }, "same number of cells in every row"],
    [{ rows: [] }, schemaRefusal],
    [{ rows: [[]] }, schemaRefusal],
  ])("refuses the table rows %j before any request", async (input, message) => {
    await expectRefusedWithoutRequest(
      "add_table_rows",
      { ...workbook, table: "Orders", ...input },
      new RegExp(message),
    );
  });

  it.each([
    [409, "conflict", "invalid_input"],
    [403, "forbidden", "authorization_failed"],
    [504, "gatewayTimeout", "provider_error"],
  ])("reports a %i from a workbook write without repeating it", async (status, graphCode, code) => {
    const failure = { error: { code: graphCode, message: "Upstream message", innerError: { code: "accessConflict" } } };
    const requests = stubResponses([Response.json(failure, { status }), Response.json(failure, { status })]);

    for (const [name, input] of [
      ["update_range", { worksheet: "Budget", address: "B4", values: [[1200]] }],
      ["add_table_rows", { table: "Orders", rows: [["Pens"]] }],
    ] as const) {
      expect(await run(name, { ...workbook, ...input })).toMatchObject({
        ok: false,
        error: { code, message: "Upstream message", details: { status } },
      });
    }
    expect(requests).toHaveLength(2);
  });
});

describe("SharePoint throttling", () => {
  it("keeps the retry delay Microsoft Graph asks for", async () => {
    stubResponses([
      Response.json(
        { error: { code: "activityLimitReached", message: "Throttled" } },
        {
          status: 429,
          headers: { "retry-after": "30" },
        },
      ),
    ]);

    expect(await run("search_sites", { query: "plan" })).toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "Throttled", details: { details: { retryAfterSeconds: 30 } } },
    });
  });
});

async function run(name: string, input: Record<string, unknown>, transitFiles?: TransitFileStore) {
  const action = provider.actions.find((candidate) => candidate.name === name);
  if (!action) throw new Error(`Unknown action ${name}`);
  const context: ExecutionContext = { getCredential: async () => credential, transitFiles };
  return executeAction(action, executors[`sharepoint.${name}`], input, context);
}

async function expectRefusedWithoutRequest(
  name: string,
  input: Record<string, unknown>,
  message: string | RegExp,
): Promise<void> {
  const requests = stubResponses([]);

  expect(await run(name, input)).toMatchObject({
    ok: false,
    error: { code: "invalid_input", message: expect.stringMatching(message) },
  });
  expect(requests).toHaveLength(0);
}

function stubResponses(responses: Response[]): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: new URL(input instanceof Request ? input.url : input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      bytes: init?.body instanceof ArrayBuffer ? new Uint8Array(init.body) : undefined,
    });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    return response;
  });
  return requests;
}

function createTransitStore(maxBytes: number, stored?: File): TransitFileStore {
  return {
    maxBytes,
    async create(file: File) {
      return {
        fileId: "transit-1",
        downloadUrl: "http://localhost/api/files/transit-1",
        sizeBytes: file.size,
        name: file.name,
        mimeType: file.type,
      };
    },
    async read(fileId: string) {
      if (!stored) throw new Error(`Unknown file ${fileId}`);
      return { file: stored, name: stored.name, mimeType: stored.type, sizeBytes: stored.size };
    },
  } as unknown as TransitFileStore;
}
