import type { NextcloudActionContext } from "./runtime.ts";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TransitFileService } from "../../server/files/transit-files.ts";
import { createNextcloudContext, nextcloudActionHandlers } from "./runtime.ts";

interface Listing {
  entries: Array<{ path: string; name: string; type: string }>;
  nextCursor: string | null;
}

interface Download {
  file: { downloadUrl: string; sizeBytes: number; name: string };
}

const temporaryPaths: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function context(fetcher: typeof fetch): NextcloudActionContext {
  return { baseUrl: "https://cloud.example", username: "tester", appPassword: "fixture", fetcher };
}

it("trims connection fields and rejects missing values with an input error", () => {
  const values = { baseUrl: "  https://cloud.example/  ", username: " tester ", appPassword: " fixture " };
  const fetcher = async () => new Response();
  expect(createNextcloudContext(values, fetcher)).toMatchObject({
    baseUrl: "https://cloud.example",
    username: "tester",
    appPassword: "fixture",
  });
  for (const field of Object.keys(values)) {
    expect(() => createNextcloudContext({ ...values, [field]: "  " }, fetcher)).toThrow(
      expect.objectContaining({ status: 400, message: `${field} is required.` }),
    );
  }
});

function davEntry(path: string, directory = false): string {
  const href = `/remote.php/dav/files/tester${path.split("/").map(encodeURIComponent).join("/")}${directory ? "/" : ""}`;
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:resourcetype>${directory ? "<d:collection/>" : ""}</d:resourcetype><d:getcontentlength>0</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
}

function davXml(entries: string): string {
  return `<d:multistatus xmlns:d="DAV:">${entries}</d:multistatus>`;
}

async function transitStore(): Promise<TransitFileService> {
  const rootDir = await mkdtemp(join(tmpdir(), "nextcloud-transit-"));
  temporaryPaths.push(rootDir);
  return new TransitFileService({ rootDir, publicOrigin: "http://localhost:3100", ttlSeconds: 3600, maxBytes: 8192 });
}

describe("Nextcloud paths and downloads", () => {
  it("reads the server file ID with the existing DAV request", async () => {
    const ctx = context(async (_url, options) => {
      expect(options?.body).toContain("<oc:fileid/>");
      const file = davEntry("/file").replace(
        "</d:prop>",
        '<oc:fileid xmlns:oc="http://owncloud.org/ns">9007199254740993</oc:fileid></d:prop>',
      );
      return new Response(davXml(file), { status: 207 });
    });
    await expect(nextcloudActionHandlers.get_file_info!({ path: "/file" }, ctx)).resolves.toMatchObject({
      entry: { fileId: "9007199254740993" },
    });
  });

  it("requests file IDs and creation times in SEARCH and tolerates missing properties", async () => {
    const ctx = context(async (_url, options) => {
      expect(options?.method).toBe("SEARCH");
      expect(options?.body).toContain("<oc:fileid/>");
      expect(options?.body).toContain("<nc:creation_time/>");
      const file = davEntry("/note.txt").replace(
        "</d:prop>",
        '<oc:fileid xmlns:oc="http://owncloud.org/ns">42</oc:fileid><nc:creation_time xmlns:nc="http://nextcloud.org/ns">1704067200</nc:creation_time></d:prop>',
      );
      return new Response(davXml(file + davEntry("/other.txt")), { status: 207 });
    });
    const result = await nextcloudActionHandlers.search_files!({ query: "txt" }, ctx);
    expect(result).toMatchObject({
      entries: [
        { path: "/note.txt", fileId: "42", createdAt: "2024-01-01T00:00:00.000Z" },
        { path: "/other.txt", fileId: null, createdAt: null },
      ],
    });
  });

  it.each([{}, { "content-encoding": "gzip", "content-length": "47" }])(
    "streams decoded DAV data within the configured transit limit",
    async (headers) => {
      const part = new Uint8Array(2048).fill(31);
      const ctx = context(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(part);
                controller.enqueue(part);
                controller.close();
              },
            }),
            { headers: new Headers(Object.entries(headers)) },
          ),
      );
      const store = await transitStore();
      ctx.transitFiles = store;
      const { file } = (await nextcloudActionHandlers.download_file!({ path: "/large.bin" }, ctx)) as Download;
      expect(file.sizeBytes).toBe(4096);
      const id = new URL(file.downloadUrl).pathname.split("/").at(-1)!;
      expect(Buffer.from(await (await store.response(id)).arrayBuffer()).equals(Buffer.alloc(4096, 31))).toBe(true);
    },
  );

  it("requests the server upload date and keeps it distinct from last modification", async () => {
    for (const [wire, expected] of [
      ["1675789581", "2023-02-07T17:06:21.000Z"],
      ["0", null],
      ["", null],
    ] as const) {
      const ctx = context(async (_url, options) => {
        expect(options?.body).toContain("<nc:upload_time/>");
        const file = davEntry("/file").replace(
          "</d:prop>",
          `<nc:upload_time xmlns:nc="http://nextcloud.org/ns">${wire}</nc:upload_time><d:getlastmodified>Sun, 01 Jan 2023 00:00:00 GMT</d:getlastmodified></d:prop>`,
        );
        return new Response(davXml(file), { status: 207 });
      });
      await expect(nextcloudActionHandlers.get_file_info!({ path: "/file" }, ctx)).resolves.toMatchObject({
        entry: { uploadedAt: expected },
      });
    }
  });

  it.each([
    ["1660000000", "2020-02-03T04:05:06Z", "2022-08-08T23:06:40.000Z"],
    ["0", "2020-02-03T04:05:06Z", "2020-02-03T04:05:06.000Z"],
    ["", "1970-01-01T00:00:00Z", null],
    ["0", "", null],
  ])(
    "exposes the server's creation date separately from upload and modification",
    async (seconds, davDate, expected) => {
      const ctx = context(async (_url, options) => {
        expect(options?.body).toContain("<nc:creation_time/>");
        expect(options?.body).toContain("<d:creationdate/>");
        const file = davEntry("/file").replace(
          "</d:prop>",
          `<nc:creation_time xmlns:nc="http://nextcloud.org/ns">${seconds}</nc:creation_time><d:creationdate>${davDate}</d:creationdate><d:getlastmodified>Sun, 01 Jan 2023 00:00:00 GMT</d:getlastmodified></d:prop>`,
        );
        return new Response(davXml(file), { status: 207 });
      });
      await expect(nextcloudActionHandlers.get_file_info!({ path: "/file" }, ctx)).resolves.toMatchObject({
        entry: { createdAt: expected, uploadedAt: null },
      });
    },
  );

  it.each(["100% soft", "two words", "资料 café", "literal%2Fname", "%2e%2e", "percent%ZZ"])(
    "round-trips the decoded name %s through listing, metadata, search, and download",
    async (name) => {
      const directory = `/${name}`;
      const path = `${directory}/${name}.txt`;
      const urls: string[] = [];
      const ctx = context(async (url, options) => {
        const pathname = new URL(String(url)).pathname;
        urls.push(pathname);
        if (options?.method === "GET") {
          const disposition = /[\u0100-\u{10ffff}]/u.test(name)
            ? `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.txt`)}`
            : `attachment; filename="${name}.txt"`;
          return new Response("content", {
            headers: { "content-type": "text/plain", "content-disposition": disposition },
          });
        }
        const entries = pathname.endsWith("/files/tester/") ? davEntry(directory, true) : davEntry(path);
        return new Response(davXml(entries), { status: 207 });
      });
      ctx.transitFiles = await transitStore();
      const root = (await nextcloudActionHandlers.list_directory!({}, ctx)) as Listing;
      expect(root.entries[0]?.path).toBe(directory);
      const children = (await nextcloudActionHandlers.list_directory!({ path: root.entries[0]!.path }, ctx)) as Listing;
      const listedPath = children.entries[0]!.path;
      expect(listedPath).toBe(path);
      await expect(nextcloudActionHandlers.get_file_info!({ path: listedPath }, ctx)).resolves.toMatchObject({
        entry: { path },
      });
      await nextcloudActionHandlers.search_files!({ path: directory, query: "test" }, ctx);
      const download = (await nextcloudActionHandlers.download_file!({ path: listedPath }, ctx)) as Download;
      expect(download.file.name).toBe(`${name}.txt`);
      const fileId = new URL(download.file.downloadUrl).pathname.split("/").pop()!;
      expect(await (await ctx.transitFiles.read(fileId)).file.text()).toBe("content");
      const base = "/remote.php/dav/files/tester";
      const encodedDirectory = `${base}/${encodeURIComponent(name)}/`;
      const encodedFile = `${encodedDirectory}${encodeURIComponent(`${name}.txt`)}`;
      expect(urls).toEqual([`${base}/`, encodedDirectory, encodedFile, "/remote.php/dav/", encodedFile]);
    },
  );

  it.each(["/../secret", "/folder/./secret", "/folder/../secret", "/folder\\secret"])(
    "rejects actual traversal or backslashes in %s before requesting the server",
    async (path) => {
      let requested = false;
      const ctx = context(async () => {
        requested = true;
        return new Response();
      });
      await expect(nextcloudActionHandlers.list_directory!({ path }, ctx)).rejects.toMatchObject({ status: 400 });
      expect(requested).toBe(false);
    },
  );

  it("stores and serves a successful zero-byte download", async () => {
    const ctx = context(
      async () => new Response("", { headers: { "content-type": "text/plain", "content-length": "0" } }),
    );
    ctx.transitFiles = await transitStore();
    const result = (await nextcloudActionHandlers.download_file!({ path: "/empty.txt" }, ctx)) as Download;
    expect(result.file).toMatchObject({ name: "empty.txt", sizeBytes: 0 });
    const fileId = new URL(result.file.downloadUrl).pathname.split("/").pop()!;
    const served = await ctx.transitFiles.response!(fileId);
    expect(served.headers.get("content-length")).toBe("0");
    expect((await served.arrayBuffer()).byteLength).toBe(0);
  });

  it("still rejects a failed HTTP download", async () => {
    const ctx = context(async () => new Response("", { status: 404 }));
    ctx.transitFiles = await transitStore();
    await expect(nextcloudActionHandlers.download_file!({ path: "/missing.txt" }, ctx)).rejects.toMatchObject({
      status: 404,
    });
  });

  it.each(["tést", "测试"])("encodes UTF-8 credentials for %s", async (username) => {
    let authorization: string | null = null;
    const ctx = context(async (_url, options) => {
      authorization = new Headers(options?.headers).get("authorization");
      return new Response(davXml(""), { status: 207 });
    });
    ctx.username = username;
    ctx.appPassword = "päss密";
    await nextcloudActionHandlers.list_directory!({}, ctx);
    expect(authorization).toBe(`Basic ${Buffer.from(`${username}:päss密`, "utf8").toString("base64")}`);
  });
});

describe("Nextcloud directory pagination", () => {
  it("returns every child across pages regardless of server ordering", async () => {
    const paths = Array.from({ length: 2051 }, (_, i) => `/file-${String(i).padStart(4, "0")}`);
    const ctx = context(
      async () =>
        new Response(
          davXml(
            davEntry("", true) +
              [...paths]
                .reverse()
                .map((path) => davEntry(path))
                .join(""),
          ),
          { status: 207 },
        ),
    );
    const all: string[] = [];
    let cursor: string | null = null;
    const sizes: number[] = [];
    do {
      const page = (await nextcloudActionHandlers.list_directory!(
        { limit: 1000, cursor: cursor ?? undefined },
        ctx,
      )) as Listing;
      all.push(...page.entries.map((entry) => entry.path));
      sizes.push(page.entries.length);
      cursor = page.nextCursor;
    } while (cursor);
    expect(sizes).toEqual([1000, 1000, 51]);
    expect(all).toEqual(paths);
  });

  it("reads a directory response larger than five MiB", async () => {
    const xml = davXml(`<!--<!DOCTYPE harmless>${"x".repeat(5 * 1024 * 1024)}-->${davEntry("/large-directory-child")}`);
    const ctx = context(
      async () => new Response(xml, { status: 207, headers: { "content-length": String(Buffer.byteLength(xml)) } }),
    );
    await expect(nextcloudActionHandlers.list_directory!({}, ctx)).resolves.toMatchObject({
      entries: [{ path: "/large-directory-child" }],
      nextCursor: null,
    });
  });

  it("continues after a removed cursor entry without skipping later files", async () => {
    let paths = ["/folder/a", "/folder/b", "/folder/c"];
    const ctx = context(
      async () => new Response(davXml(paths.map((path) => davEntry(path)).join("")), { status: 207 }),
    );
    const first = (await nextcloudActionHandlers.list_directory!({ path: "/folder", limit: 2 }, ctx)) as Listing;
    paths = ["/folder/0-new", "/folder/a", "/folder/c", "/folder/d"];
    const second = (await nextcloudActionHandlers.list_directory!(
      { path: "/folder", limit: 2, cursor: first.nextCursor },
      ctx,
    )) as Listing;
    expect(second.entries.map((entry) => entry.path)).toEqual(["/folder/c", "/folder/d"]);
    expect(second.nextCursor).toBeNull();
    const rescan = (await nextcloudActionHandlers.list_directory!({ path: "/folder" }, ctx)) as Listing;
    expect(rescan.entries.map((entry) => entry.path)).toEqual(paths);
  });

  it("rejects a cursor from another directory", async () => {
    const ctx = context(async () => {
      throw new Error("Unexpected request");
    });
    await expect(
      nextcloudActionHandlers.list_directory!({ path: "/folder", cursor: "/other/file" }, ctx),
    ).rejects.toMatchObject({ status: 400 });
  });
});

it("searches at the DAV root, scopes by decoded path and returns reusable file paths", async () => {
  const path = "/Shared & reports/Q1 file.txt";
  const ctx = context(async (url, options) => {
    expect(String(url)).toBe("https://cloud.example/team/remote.php/dav/");
    expect(options?.method).toBe("SEARCH");
    expect(options?.body).toContain("<d:href>/files/tester/Shared &amp; reports</d:href>");
    expect(options?.body).toContain("<d:literal>%Q1\\_ &amp; Q2\\%%</d:literal>");
    expect(options?.body).toContain("<d:limit><d:nresults>250</d:nresults></d:limit>");
    const relative = davEntry(path).replace("/remote.php/dav/files/", "/files/");
    const full = davEntry("/Shared & reports/Q2.txt").replace("/remote.php/", "/team/remote.php/");
    return new Response(davXml(relative + full), { status: 207 });
  });
  ctx.baseUrl = "https://cloud.example/team";
  const result = await nextcloudActionHandlers.search_files!(
    { path: "/Shared & reports", query: "Q1_ & Q2%", limit: 250 },
    ctx,
  );
  expect(result).toMatchObject({ entries: [{ path }, { path: "/Shared & reports/Q2.txt" }] });
});

it("uses the user's files root for global search and rejects another user's results", async () => {
  const ctx = context(async (_url, options) => {
    expect(options?.body).toContain("<d:href>/files/tester</d:href>");
    const foreign = davEntry("/file.txt").replace("/remote.php/dav/files/tester/", "/files/tester2/");
    return new Response(davXml(foreign), { status: 207 });
  });
  await expect(nextcloudActionHandlers.search_files!({ query: "file" }, ctx)).rejects.toMatchObject({ status: 502 });
});

it.each(["<html>login</html>", '<!DOCTYPE d:multistatus><d:multistatus xmlns:d="DAV:"/>'])(
  "rejects non-DAV responses and XML declarations: %s",
  async (xml) => {
    await expect(
      nextcloudActionHandlers.list_directory(
        {},
        context(async () => new Response(xml)),
      ),
    ).rejects.toMatchObject({ status: 502 });
  },
);

it("cancels oversized DAV responses without a content length", async () => {
  let cancelled = false;
  let remaining = 22;
  const chunk = new Uint8Array(1024 * 1024);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const ctx = context(async () => new Response(stream, { status: 207 }));
  await expect(nextcloudActionHandlers.list_directory!({ limit: 1 }, ctx)).rejects.toMatchObject({ status: 413 });
  expect(cancelled).toBe(true);
});
