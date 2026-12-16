import type { ExecutionContext, ResolvedCredential, TransitFileUpload, TransitFileWriter } from "../../core/types.ts";

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { TransitFileService } from "../../server/files/transit-files.ts";
import { provider } from "./definition.ts";
import { executors } from "./executors.ts";

const imageBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff, 0x80]);
const fileInfo = {
  id: "image-id",
  name: "screenshot.png",
  mime_type: "image/png",
  size: imageBytes.length,
  width: 1,
  height: 1,
};
const credential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "mattermost-secret",
  values: { instanceUrl: "https://chat.example/company/api/v4" },
  profile: { accountId: "user-id", displayName: "Mattermost user", grantedScopes: [] },
  metadata: {},
};

let rootDir: string;
let store: TransitFileService;

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), "mattermost-files-"));
  store = new TransitFileService({
    rootDir,
    publicOrigin: "https://connector.example",
    ttlSeconds: 3600,
    maxBytes: 1024,
  });
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDefaultGuardedFetchDnsLookup(undefined);
  await store.cleanupExpired();
  await rm(rootDir, { recursive: true, force: true });
});

function stubResponses(responses: Response[]) {
  const fetcher = vi.fn<typeof fetch>(async () => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected Mattermost request");
    return response;
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function execute(name: string, input: Record<string, unknown>, overrides: Partial<ExecutionContext> = {}) {
  return executeAction(
    provider.actions.find((action) => action.name === name)!,
    executors[`mattermost.${name}`],
    input,
    {
      getCredential: async () => credential,
      transitFiles: store,
      ...overrides,
    },
  );
}

describe("Mattermost attachments", () => {
  it.each(["list_post_files", "get_file_info", "download_file"])(
    "requires an ID in the %s action schema",
    async (name) => {
      const getCredential = vi.fn();
      await expect(execute(name, {}, { getCredential })).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
      expect(getCredential).not.toHaveBeenCalled();
    },
  );

  it("discovers attachment IDs on posts and lists file metadata without downloading contents", async () => {
    const post = { id: "post-id", message: "Screenshot", file_ids: [fileInfo.id] };
    const fetcher = stubResponses([
      Response.json({ order: [post.id], posts: { [post.id]: post } }),
      Response.json([fileInfo]),
      Response.json(fileInfo),
      Response.json([]),
    ]);
    await expect(execute("list_channel_posts", { channelId: "channel-id" })).resolves.toMatchObject({
      ok: true,
      output: { posts: [post] },
    });
    await expect(execute("list_post_files", { postId: post.id })).resolves.toEqual({
      ok: true,
      output: { files: [fileInfo], raw: [fileInfo] },
    });
    await expect(execute("get_file_info", { fileId: fileInfo.id })).resolves.toEqual({
      ok: true,
      output: { file: fileInfo, raw: fileInfo },
    });
    await expect(execute("list_post_files", { postId: "empty-post" })).resolves.toEqual({
      ok: true,
      output: { files: [], raw: [] },
    });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://chat.example/company/api/v4/channels/channel-id/posts",
      "https://chat.example/company/api/v4/posts/post-id/files/info",
      "https://chat.example/company/api/v4/files/image-id/info",
      "https://chat.example/company/api/v4/posts/empty-post/files/info",
    ]);
    expect(await readdir(rootDir)).toEqual([]);
  });

  it.each(["streamed", "buffered"])("returns a retrievable image with exact bytes using %s storage", async (mode) => {
    const fetcher = stubResponses([
      Response.json(fileInfo),
      new Response(imageBytes, { headers: { "content-type": "application/octet-stream" } }),
    ]);
    const create = vi.spyOn(store, "create");
    const transitFiles: TransitFileWriter =
      mode === "streamed"
        ? store
        : {
            maxBytes: store.maxBytes,
            create: (file) => store.create(file),
            read: (id) => store.read(id),
            delete: (id) => store.delete(id),
          };
    const result = await execute("download_file", { fileId: fileInfo.id }, { transitFiles });
    expect(result).toMatchObject({
      ok: true,
      output: {
        fileId: fileInfo.id,
        file: { name: fileInfo.name, mimeType: "image/png", sizeBytes: imageBytes.length },
      },
    });
    if (!result.ok) throw new Error("Mattermost download failed");
    const { file } = result.output as { file: TransitFileUpload };
    expect(file.downloadUrl).toBe(`https://connector.example/api/files/${file.fileId}`);
    expect(file.fileId).not.toBe(fileInfo.id);
    const downloaded = await store.response(file.fileId);
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(imageBytes);
    expect(downloaded.headers.get("content-type")).toBe("image/png");
    expect(downloaded.headers.get("content-disposition")).toContain(fileInfo.name);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://chat.example/company/api/v4/files/image-id/info",
      "https://chat.example/company/api/v4/files/image-id",
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer mattermost-secret");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(new Headers(fetcher.mock.calls[1]![1]?.headers).get("accept")).toBe("*/*");
    expect(create).toHaveBeenCalledTimes(mode === "streamed" ? 0 : 1);
  });

  it("reads metadata without a MIME type and uses the response type for the download", async () => {
    const file = { id: "empty-file", name: "empty.txt", size: 0 };
    stubResponses([
      Response.json([file]),
      Response.json(file),
      Response.json(file),
      new Response(null, { headers: { "content-type": "text/plain" } }),
    ]);
    await expect(execute("list_post_files", { postId: "post" })).resolves.toMatchObject({
      ok: true,
      output: { files: [file] },
    });
    await expect(execute("get_file_info", { fileId: file.id })).resolves.toMatchObject({ ok: true, output: { file } });
    await expect(execute("download_file", { fileId: file.id })).resolves.toMatchObject({
      ok: true,
      output: { file: { name: "empty.txt", mimeType: "text/plain", sizeBytes: 0 } },
    });
  });

  it.each([401, 403, 404, 429, 500])(
    "reports an upstream %s download failure without storing an error page",
    async (status) => {
      stubResponses([Response.json(fileInfo), Response.json({ message: "Attachment unavailable" }, { status })]);
      await expect(execute("download_file", { fileId: fileInfo.id })).resolves.toMatchObject({
        ok: false,
        error: {
          message: "Attachment unavailable",
          details: { status: status === 403 ? 401 : status === 404 ? 400 : status === 500 ? 502 : status },
        },
      });
      expect(await readdir(rootDir)).toEqual([]);
    },
  );

  it("does not download when attachment metadata is inaccessible", async () => {
    const fetcher = stubResponses([Response.json({ message: "No access" }, { status: 403 })]);
    await expect(execute("download_file", { fileId: fileInfo.id })).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed" },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["metadata", "content-length", "stream"])("enforces the storage limit from %s", async (source) => {
    const fetcher = stubResponses([
      Response.json({ ...fileInfo, size: source === "metadata" ? 1025 : 0 }),
      new Response(new Uint8Array(1025), { headers: source === "content-length" ? { "content-length": "1025" } : {} }),
    ]);
    await expect(execute("download_file", { fileId: fileInfo.id })).resolves.toMatchObject({
      ok: false,
      error: { details: { status: 413 } },
    });
    expect(fetcher).toHaveBeenCalledTimes(source === "metadata" ? 1 : 2);
    expect(await readdir(rootDir)).toEqual([]);
  });

  it("requires transit storage before making an upstream request", async () => {
    const fetcher = stubResponses([]);
    await expect(execute("download_file", { fileId: fileInfo.id }, { transitFiles: undefined })).resolves.toMatchObject(
      { ok: false, error: { message: expect.stringContaining("transit file storage") } },
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["", " ", ".", "..", "../users", "file?x=1", "file#fragment"])(
    "rejects invalid attachment IDs: %j",
    async (fileId) => {
      const fetcher = stubResponses([]);
      await expect(execute("download_file", { fileId })).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("strips the Mattermost token when a file redirects to another origin", async () => {
    const fetcher = stubResponses([
      Response.json(fileInfo),
      new Response(null, { status: 302, headers: { location: "https://cdn.example/image.png" } }),
      new Response(imageBytes),
    ]);
    await expect(execute("download_file", { fileId: fileInfo.id })).resolves.toMatchObject({ ok: true });
    const [url, init] = fetcher.mock.calls[2]!;
    expect(String(url)).toBe("https://cdn.example/image.png");
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  });

  it("blocks a file redirect to a reserved network address", async () => {
    const fetcher = stubResponses([
      Response.json(fileInfo),
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/private" } }),
    ]);
    await expect(execute("download_file", { fileId: fileInfo.id })).resolves.toMatchObject({ ok: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await readdir(rootDir)).toEqual([]);
  });

  it("rejects an instance resolving to a private address before sending the token", async () => {
    const fetcher = stubResponses([]);
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "10.0.0.1", family: 4 }]);
    await expect(execute("download_file", { fileId: fileInfo.id })).resolves.toMatchObject({ ok: false });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels a stalled file body and leaves no partial file", async () => {
    const controller = new AbortController();
    const createFromStream = store.createFromStream.bind(store);
    vi.spyOn(store, "createFromStream").mockImplementation(async (file) => {
      const pending = createFromStream(file);
      controller.abort();
      return pending;
    });
    stubResponses([Response.json(fileInfo), new Response(new ReadableStream())]);
    await expect(
      execute("download_file", { fileId: fileInfo.id }, { signal: controller.signal }),
    ).resolves.toMatchObject({
      ok: false,
      error: { details: { status: 504 } },
    });
    expect(await readdir(rootDir)).toEqual([]);
  });
});
