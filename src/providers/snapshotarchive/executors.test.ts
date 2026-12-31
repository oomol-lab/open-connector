import type { ExecutionContext, ResolvedCredential, TransitFileWriter } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const base = "https://api.snapshotarchive.com/v1";
const snapshotId = "5b1f0c7e-8d2a-4c3b-9e4f-1a2b3c4d5e6f";
const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "snapshotarchive:1", displayName: "Ada", grantedScopes: [] },
  metadata: {},
};
const stored: File[] = [];
const transitFiles = {
  maxBytes: 1024,
  async create(file: File) {
    stored.push(file);
    return {
      fileId: "file-1",
      downloadUrl: "https://files.test/file-1",
      sizeBytes: file.size,
      name: file.name,
      mimeType: file.type,
    };
  },
  async delete() {
    return stored.pop() !== undefined;
  },
} as Partial<TransitFileWriter> as TransitFileWriter;
const context: ExecutionContext = { getCredential: async () => credential, transitFiles };
const run = (name: string, input: Record<string, unknown> = {}, executionContext = context) =>
  executors[`snapshotarchive.${name}`]!(input, executionContext);

function mockApi(...responses: Response[]) {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responses.shift()!);
  vi.stubGlobal("fetch", fetcher);
  return () =>
    fetcher.mock.calls.map(([url, init]) => ({
      method: init?.method ?? "GET",
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));
}
const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

beforeEach(setupProviderFetchTest);

afterEach(() => {
  stored.length = 0;
  vi.unstubAllGlobals();
});

describe("snapshotarchive", () => {
  it("validates the key with the account endpoint and reports a refused key as a form error", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe(`${base}/account`);
      return Response.json({ data: { id: 7, name: "Ada" } });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      profile: { accountId: "snapshotarchive:7", displayName: "Ada" },
    });

    const refused = { error: { code: "ip_not_allowed", message: "This IP is not allowed.", status: 403 } };
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        { fetcher: async () => Response.json(refused, { status: 403 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "This IP is not allowed." });
  });

  it("keeps the paging of lists and unwraps single items", async () => {
    const list = { data: [{ id: 42 }], meta: { current_page: 1, per_page: 20, total: 1, last_page: 1 } };
    const usage = { monitors: { used: 1, limit: 25, remaining: 24 } };
    const calls = mockApi(
      Response.json(list),
      Response.json(list),
      Response.json(list),
      Response.json({ data: { id: 42 } }),
      Response.json({ data: { id: snapshotId } }),
      Response.json({ data: usage }),
    );
    const day = { monitor_id: 42, captured_before: "2026-12-01T23:59:59Z", status: "completed", per_page: 1 };
    await expect(run("list_monitors", { url: "example.com/a&b", page: 2 })).resolves.toEqual({
      ok: true,
      output: list,
    });
    await expect(run("list_snapshots", day)).resolves.toEqual({ ok: true, output: list });
    await expect(run("list_diffs", { monitor_id: 42, is_significant: true })).resolves.toEqual({
      ok: true,
      output: list,
    });
    await expect(run("get_monitor", { monitor_id: 42 })).resolves.toEqual({ ok: true, output: { id: 42 } });
    await expect(run("get_snapshot", { snapshot_id: snapshotId })).resolves.toEqual({
      ok: true,
      output: { id: snapshotId },
    });
    await expect(run("get_usage")).resolves.toEqual({ ok: true, output: usage });

    expect(calls().map(({ url }) => url)).toEqual([
      `${base}/monitors?url=example.com%2Fa%26b&page=2`,
      `${base}/monitors/42/snapshots?captured_before=2026-12-01T23%3A59%3A59Z&status=completed&per_page=1`,
      `${base}/monitors/42/diffs?is_significant=true`,
      `${base}/monitors/42`,
      `${base}/snapshots/${snapshotId}`,
      `${base}/account/usage`,
    ]);
    expect(calls().every((call) => call.method === "GET" && call.authorization === "Bearer test-key")).toBe(true);
  });

  it("creates a monitor, starts a capture, and says where to look when a write may have gone through", async () => {
    const input = { url: "https://example.com", hide_selectors: ["#chat"], alert_enabled: false };
    const queued = { message: "Snapshot queued.", snapshot_id: snapshotId };
    const calls = mockApi(
      Response.json({ data: { id: 42 } }, { status: 201 }),
      Response.json({ data: queued }, { status: 202 }),
      Response.json({ message: "Server Error" }, { status: 500 }),
    );
    await expect(run("create_monitor", input)).resolves.toEqual({ ok: true, output: { id: 42 } });
    await expect(run("trigger_snapshot", { monitor_id: 42 })).resolves.toEqual({ ok: true, output: queued });
    await expect(run("create_monitor", input)).resolves.toMatchObject({
      error: { code: "provider_error", message: expect.stringContaining("look in list_monitors") },
    });
    expect(calls().map(({ method, url, body }) => [method, url, body])).toEqual([
      ["POST", `${base}/monitors`, input],
      ["POST", `${base}/monitors/42/trigger`, undefined],
      ["POST", `${base}/monitors`, input],
    ]);
  });

  it("follows the storage redirect of a screenshot without the API key", async () => {
    const signed = "https://storage.example.com/shot.jpg?signature=abc";
    const calls = mockApi(redirectTo(signed), new Response("jpeg", { headers: { "content-type": "image/jpeg" } }));
    await expect(run("download_snapshot", { snapshot_id: snapshotId })).resolves.toEqual({
      ok: true,
      output: {
        file: {
          fileId: "file-1",
          name: `snapshot-${snapshotId}.jpg`,
          mimeType: "image/jpeg",
          sizeBytes: 4,
          downloadUrl: "https://files.test/file-1",
        },
      },
    });
    expect(calls().map(({ url, authorization }) => [url, authorization])).toEqual([
      [`${base}/snapshots/${snapshotId}/screenshot`, "Bearer test-key"],
      [signed, null],
    ]);
  });

  it("stores the PDF that the API sends itself", async () => {
    const calls = mockApi(new Response("%PDF", { headers: { "content-type": "application/pdf" } }));
    await expect(run("download_snapshot", { snapshot_id: snapshotId, format: "pdf" })).resolves.toMatchObject({
      ok: true,
      output: { file: { name: `snapshot-${snapshotId}.pdf`, mimeType: "application/pdf" } },
    });
    expect(calls().map(({ url }) => url)).toEqual([`${base}/snapshots/${snapshotId}/pdf`]);
  });

  it("refuses private redirects, other content, empty files and a missing file store", async () => {
    const input = { snapshot_id: snapshotId };
    const calls = mockApi(
      redirectTo("http://127.0.0.1/internal"),
      Response.json({ data: {} }),
      new Response(new Uint8Array(), { headers: { "content-type": "image/png" } }),
      Response.json({ message: "No screenshot available." }, { status: 404 }),
    );
    await expect(run("download_snapshot", input)).resolves.toMatchObject({ error: { code: "provider_error" } });
    expect(calls()).toHaveLength(1);
    await expect(run("download_snapshot", input)).resolves.toMatchObject({
      error: { code: "provider_error", message: expect.stringContaining("application/json") },
    });
    await expect(run("download_snapshot", input)).resolves.toMatchObject({
      error: { code: "provider_error", message: "SnapshotArchive returned an empty file" },
    });
    await expect(run("download_snapshot", input)).resolves.toMatchObject({
      error: { message: "No screenshot available." },
    });
    await expect(run("download_snapshot", input, { getCredential: async () => credential })).resolves.toMatchObject({
      error: { message: expect.stringContaining("transit file storage") },
    });
    expect(calls()).toHaveLength(4);
    expect(stored).toEqual([]);
  });

  it("reads the error shapes and keeps the retry delay", async () => {
    mockApi(
      Response.json(
        { error: { code: "expired_api_key", message: "The API key has expired.", status: 401 } },
        { status: 401 },
      ),
      Response.json({ message: "Invalid.", errors: { url: ["The url field must be a valid URL."] } }, { status: 422 }),
      Response.json(
        { message: "Your plan includes 25 URLs.", error: "plan_limit_reached", limit: 25 },
        { status: 422 },
      ),
      Response.json({ message: "Too Many Attempts." }, { status: 429, headers: { "retry-after": "45" } }),
    );
    await expect(run("list_monitors")).resolves.toMatchObject({
      error: { code: "authorization_failed", message: "The API key has expired." },
    });
    await expect(run("list_monitors")).resolves.toMatchObject({
      error: { code: "invalid_input", message: "The url field must be a valid URL." },
    });
    await expect(run("list_monitors")).resolves.toMatchObject({
      error: { code: "invalid_input", message: "Your plan includes 25 URLs." },
    });
    await expect(run("list_monitors")).resolves.toMatchObject({
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 45 } } },
    });
  });
});
