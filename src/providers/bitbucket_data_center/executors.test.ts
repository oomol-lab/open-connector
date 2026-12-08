import type { ExecutionContext, ExecutionResult, ResolvedCredential } from "../../core/types.ts";

import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { withProviderNetworkPolicy } from "../../core/provider-network-policy.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

const instanceUrl = "https://bitbucket.example.com/git";
const restUrl = `${instanceUrl}/rest`;
const repository = { projectKey: "PRJ", repositorySlug: "my-repo" };
const pullRequest = { ...repository, pullRequestId: 7 };
const pullRequestUrl = `${restUrl}/api/latest/projects/PRJ/repos/my-repo/pull-requests/7`;

interface SentRequest {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

let sent: SentRequest[];
let respond: (request: SentRequest) => Response;

beforeEach(() => {
  sent = [];
  respond = () => Response.json({});
  setDefaultGuardedFetchDnsLookup(null);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const request: SentRequest = {
      url: String(input),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    sent.push(request);
    return respond(request);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

function executionContext(
  values: Record<string, string> = { baseUrl: instanceUrl },
  metadata: Record<string, unknown> = {},
): ExecutionContext {
  const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
    authType: "api_key",
    apiKey: "secret",
    values,
    profile: { accountId: "test", displayName: "Test", grantedScopes: [] },
    metadata,
  };
  return { getCredential: async () => credential };
}

async function run(
  name: string,
  input: Record<string, unknown>,
  context = executionContext(),
): Promise<ExecutionResult> {
  return executors[`bitbucket_data_center.${name}`]!(input, context);
}

function validate(values: Record<string, string>): Promise<unknown> {
  return credentialValidators.apiKey!({ apiKey: "secret", values }, { fetcher: globalThis.fetch });
}

function bitbucketError(status: number, errors: unknown[], headers?: Record<string, string>): Response {
  return Response.json({ errors }, { status, headers });
}

describe("bitbucket_data_center connection", () => {
  it("uses Bearer without a username and Basic with one, for actions and the proxy", async () => {
    const basic = `Basic ${Buffer.from("josé:secret", "utf8").toString("base64")}`;
    const named = executionContext({ baseUrl: instanceUrl, username: "josé" });

    await run("get_repository", repository);
    await run("get_repository", repository, named);
    await proxy({ method: "GET", endpoint: "/insights/latest/x" }, executionContext());
    await proxy({ method: "GET", endpoint: "/insights/latest/x" }, named);

    expect(sent.map(({ headers }) => headers.get("authorization"))).toEqual([
      "Bearer secret",
      basic,
      "Bearer secret",
      basic,
    ]);
    expect(sent[2]!.url).toBe(`${restUrl}/insights/latest/x`);
  });

  it.each([instanceUrl, `${instanceUrl}/`, `${instanceUrl}/rest`, `${instanceUrl}/rest/api/1.0/`])(
    "keeps the context path and accepts a pasted API URL: %s",
    async (baseUrl) => {
      await run("get_repository", repository, executionContext({ baseUrl }));
      expect(sent[0]!.url).toBe(`${restUrl}/api/latest/projects/PRJ/repos/my-repo`);
    },
  );

  it("reaches private or plain-HTTP instances only when the deployment allows it", async () => {
    const lan = executionContext({ baseUrl: "http://192.168.1.10:7990" });
    const plain = executionContext({ baseUrl: "http://bitbucket.example.com" });

    for (const context of [lan, plain]) {
      expect(await run("get_repository", repository, context)).toMatchObject({ ok: false });
      expect(await proxy({ method: "GET", endpoint: "/api/latest/projects" }, context)).toMatchObject({ ok: false });
    }
    await expect(validate({ baseUrl: "http://192.168.1.10:7990" })).rejects.toMatchObject({ status: 400 });
    expect(sent).toEqual([]);

    await withProviderNetworkPolicy({ allowPrivateNetwork: true }, async () => {
      expect(await run("get_repository", repository, lan)).toMatchObject({ ok: true });
      expect(await proxy({ method: "GET", endpoint: "/api/latest/projects" }, lan)).toMatchObject({ ok: true });
    });
  });

  it("identifies a token's user from Bitbucket's response, matching the username exactly", async () => {
    respond = ({ url }) => {
      if (!url.includes("/users")) return Response.json({ values: [] }, { headers: { "x-ausername": "jane" } });
      return url.includes("start=0")
        ? Response.json({
            isLastPage: false,
            nextPageStart: 130,
            values: [{ id: 1, name: "jane.other", slug: "jane.other", displayName: "Not Jane" }],
          })
        : Response.json({ values: [{ id: 2, name: "Jane", slug: "jane", displayName: "Jane Citizen" }] });
    };

    expect(await validate({ baseUrl: instanceUrl })).toEqual({
      profile: {
        accountId: "bitbucket_data_center:bitbucket.example.com/git:2",
        displayName: "Jane Citizen (bitbucket.example.com/git)",
      },
      metadata: { userSlug: "jane" },
    });
    expect(sent.map(({ url }) => url)).toEqual([
      `${restUrl}/api/latest/repos?permission=REPO_READ&limit=1`,
      `${restUrl}/api/latest/users?filter=jane&start=0&limit=100`,
      `${restUrl}/api/latest/users?filter=jane&start=130&limit=100`,
    ]);
  });

  it("connects a repository token that may not look users up", async () => {
    respond = ({ url }) =>
      url.includes("/users")
        ? bitbucketError(401, [{ message: "Not permitted." }])
        : Response.json({ values: [{ id: 1 }] }, { headers: { "x-ausername": "access-token-user" } });

    expect(await validate({ baseUrl: instanceUrl })).toMatchObject({
      profile: { displayName: "access-token-user (bitbucket.example.com/git)" },
      metadata: { userSlug: undefined },
    });
  });

  it("does not mistake an anonymous answer for a working credential", async () => {
    respond = () => Response.json({ values: [] });
    await expect(validate({ baseUrl: instanceUrl })).rejects.toMatchObject({ status: 400 });

    respond = () => Response.json({ values: [{ id: 1 }] });
    expect(await validate({ baseUrl: instanceUrl })).toEqual({ profile: { displayName: "bitbucket.example.com/git" } });
  });

  it("preserves ambiguous authentication and permission failures without requesting new credentials", async () => {
    respond = () => bitbucketError(401, [{ context: null, message: "Authentication failed." }]);

    await expect(validate({ baseUrl: instanceUrl })).rejects.toMatchObject({ status: 401 });
    expect(await run("get_repository", repository)).toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: "Authentication failed.",
      },
    });
  });
});

describe("bitbucket_data_center requests", () => {
  it("pages with Bitbucket's own next start and drops it on the last page", async () => {
    respond = () => Response.json({ isLastPage: false, nextPageStart: 91, values: [{ id: 1 }] });
    expect(await run("list_pull_requests", { ...repository, start: 25, branch: "main" })).toEqual({
      ok: true,
      output: { pullRequests: [{ id: 1 }], pagination: { isLastPage: false, nextPageStart: 91 } },
    });
    const query = new URL(sent[0]!.url).searchParams;
    expect(Object.fromEntries(query)).toEqual({ start: "25", at: "refs/heads/main" });

    respond = () => Response.json({ isLastPage: true, nextPageStart: 2, values: [] });
    expect(await run("list_projects", {})).toMatchObject({
      output: { pagination: { isLastPage: true, nextPageStart: null } },
    });
  });

  it("encodes file paths by segment and refuses to leave the declared endpoint", async () => {
    respond = () => new Response("hi");
    await run("get_file_content", { ...repository, path: "/docs/a b#1.md", at: "feature/x" });
    expect(sent[0]!.url).toBe(`${restUrl}/api/latest/projects/PRJ/repos/my-repo/raw/docs/a%20b%231.md?at=feature%2Fx`);

    for (const input of [
      { ...repository, path: "../../../admin" },
      { ...repository, path: "/" },
      { projectKey: "..", repositorySlug: "my-repo", path: "a" },
    ]) {
      expect(await run("get_file_content", input)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
    expect(sent).toHaveLength(1);
  });

  it("returns text as UTF-8, binary as base64, and rejects oversized files", async () => {
    respond = () => new Response("héllo");
    expect(await run("get_file_content", { ...repository, path: "a" })).toMatchObject({
      output: { content: "héllo", encoding: "utf-8", sizeBytes: 6 },
    });

    respond = () => new Response(new Uint8Array([0xff, 0xfe]));
    expect(await run("get_file_content", { ...repository, path: "a" })).toMatchObject({
      output: { content: "//4=", encoding: "base64", sizeBytes: 2 },
    });

    respond = () => new Response("x".repeat(1024 * 1024 + 1));
    expect(await run("get_file_content", { ...repository, path: "a" })).toMatchObject({
      ok: false,
      error: { details: { status: 413 } },
    });
  });

  it("asks for a plain-text diff of the whole pull request or of one file", async () => {
    respond = () => new Response("diff --git");
    await run("get_pull_request_diff", pullRequest);
    await run("get_pull_request_diff", { ...pullRequest, path: "src/a.ts", ignoreWhitespace: true });

    expect(sent.map(({ url }) => url)).toEqual([
      `${pullRequestUrl}.diff`,
      `${pullRequestUrl}/diff/src/a.ts?whitespace=ignore-all`,
    ]);
    expect(sent.map(({ headers }) => headers.get("accept"))).toEqual(["text/plain", "text/plain"]);
  });

  it("surfaces Bitbucket's messages, conflict status, and retry delay", async () => {
    respond = () =>
      bitbucketError(409, [
        { context: "version", message: "Out of date." },
        { context: null, message: "Try again." },
      ]);
    expect(await run("merge_pull_request", { ...pullRequest, version: 3 })).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "version: Out of date. Try again.", details: { status: 409 } },
    });
    expect(sent[0]).toMatchObject({ method: "POST", url: `${pullRequestUrl}/merge?version=3`, body: {} });
    expect(
      await proxy(
        { method: "POST", endpoint: "/api/latest/projects/PRJ/repos/repo/pull-requests/7/merge" },
        executionContext(),
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "invalid_input", details: { status: 409 } },
    });
    respond = () => bitbucketError(404, [{ message: "Repository not found." }]);
    expect(await run("get_repository", repository)).toMatchObject({
      ok: false,
      error: { code: "invalid_input", details: { status: 404 } },
    });

    respond = () => bitbucketError(429, [], { "retry-after": "5" });
    expect(await run("get_repository", repository)).toMatchObject({
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 5 } } },
    });
  });

  it("explains a login page returned in place of JSON", async () => {
    respond = () => new Response("<html>Log in</html>");
    expect(await run("get_repository", repository)).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: expect.stringContaining("instance URL") },
    });
  });
});

describe("bitbucket_data_center pull request writes", () => {
  it("keeps the fields an update leaves out, including reviewers and the description", async () => {
    respond = ({ method }) =>
      method === "GET"
        ? Response.json({
            version: 4,
            title: "Old",
            description: "Keep me",
            draft: true,
            reviewers: [{ user: { name: "ann", id: 1 }, approved: true }],
          })
        : Response.json({});

    await run("update_pull_request", { ...pullRequest, version: 3, title: "New" });
    await run("update_pull_request", {
      ...pullRequest,
      version: 4,
      description: "",
      reviewers: [],
      targetBranch: "dev",
    });

    const writes = sent.filter(({ method }) => method === "PUT").map(({ body }) => body);
    expect(writes).toEqual([
      { version: 3, title: "New", description: "Keep me", reviewers: [{ user: { name: "ann" } }], draft: true },
      { version: 4, title: "Old", description: "", reviewers: [], toRef: { id: "refs/heads/dev" }, draft: true },
    ]);
  });

  it("opens a pull request from the same repository or from a fork", async () => {
    const input = { ...repository, title: "T", sourceBranch: "feature/x", targetBranch: "main" };
    await run("create_pull_request", input);
    await run("create_pull_request", { ...input, sourceProjectKey: "~ann", sourceRepositorySlug: "fork" });

    const target = { slug: "my-repo", project: { key: "PRJ" } };
    expect(sent[0]!.body).toEqual({
      title: "T",
      fromRef: { id: "refs/heads/feature/x", repository: target },
      toRef: { id: "refs/heads/main", repository: target },
    });
    expect(sent[1]!.body).toMatchObject({
      fromRef: { repository: { slug: "fork", project: { key: "~ann" } } },
      toRef: { repository: target },
    });
  });

  it("anchors a comment to a line, replies without an anchor, and creates tasks", async () => {
    await run("create_pull_request_comment", {
      ...pullRequest,
      text: "Fix",
      severity: "BLOCKER",
      path: "src/a.ts",
      line: 12,
      lineType: "ADDED",
      fileType: "TO",
    });
    await run("create_pull_request_comment", { ...pullRequest, text: "Agreed", parentCommentId: 5 });

    expect(sent.map(({ body }) => body)).toEqual([
      {
        text: "Fix",
        severity: "BLOCKER",
        anchor: { path: "src/a.ts", line: 12, lineType: "ADDED", fileType: "TO" },
      },
      { text: "Agreed", parent: { id: 5 } },
    ]);
  });

  it("reviews as the connected user and asks for a slug when the connection has none", async () => {
    const input = { ...pullRequest, status: "APPROVED", lastReviewedCommit: "abc" };
    await run(
      "set_pull_request_review_status",
      input,
      executionContext({ baseUrl: instanceUrl }, { userSlug: "jane" }),
    );
    expect(sent[0]).toMatchObject({
      method: "PUT",
      url: `${pullRequestUrl}/participants/jane`,
      body: { status: "APPROVED", lastReviewedCommit: "abc" },
    });

    expect(await run("set_pull_request_review_status", input)).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: expect.stringContaining("userSlug") },
    });
  });

  it("accepts the empty responses of build statuses and annotations", async () => {
    respond = () => new Response(null, { status: 204 });
    const commit = { ...repository, commitId: "abc" };
    const build = { ...commit, key: "ci", state: "SUCCESSFUL", url: "https://ci.example.com/1", durationMs: 10 };
    const annotations = [{ message: "Bug", severity: "HIGH" }];

    expect(await run("set_build_status", build)).toEqual({ ok: true, output: { ok: true } });
    expect(await run("add_insight_annotations", { ...commit, reportKey: "com.x", annotations })).toEqual({
      ok: true,
      output: { ok: true },
    });
    expect(sent[0]!.body).toEqual({ key: "ci", state: "SUCCESSFUL", url: "https://ci.example.com/1", duration: 10 });
    expect(sent[1]).toMatchObject({
      url: `${restUrl}/insights/latest/projects/PRJ/repos/my-repo/commits/abc/reports/com.x/annotations`,
      body: { annotations },
    });
  });
});
