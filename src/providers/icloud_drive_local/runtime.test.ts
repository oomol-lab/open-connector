import type { TransitFileUpload, TransitFileWriter } from "../../core/types.ts";
import type { ICloudDriveActionContext } from "./runtime.ts";

import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { icloudDriveLocalActions } from "./actions.ts";
import { createICloudDriveActionContext, icloudDriveLocalActionHandlers } from "./runtime.ts";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile }));

interface DirectoryPage {
  entries: Array<{ path: string }>;
  truncated: boolean;
  nextCursor: string | null;
}

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

describe("icloud_drive_local runtime", () => {
  it.each(["AbortError", "TimeoutError"])("recognizes %s from both macOS commands", async (name) => {
    const context = createICloudDriveActionContext();
    for (const command of [context.isDataless, context.requestHydration]) {
      execFile.mockImplementationOnce((_file, _args, _options, callback) =>
        callback(Object.assign(new Error("private path"), { name }), "", ""),
      );
      await expect(command("/fixture")).rejects.toMatchObject({
        status: 503,
        message: "The local iCloud Drive read was cancelled.",
      });
    }
  });

  it("reports unsupported hosts without touching the filesystem", async () => {
    const output = await icloudDriveLocalActionHandlers.get_status!(
      {},
      createContext("/path/that/does/not/exist", { platform: "linux" }),
    );

    expect(output).toMatchObject({
      platform: "linux",
      platformSupported: false,
      rootAvailable: false,
      rootReadable: false,
      hydrationAvailable: false,
      ready: false,
      reason: "This provider requires macOS.",
    });
  });

  it("lists immediate entries and reports exact placeholder metadata on demand", async () => {
    const root = await createTemporaryDirectory("icloud-drive-root-");
    await mkdir(join(root, "Folder"));
    await writeFile(join(root, "report.txt"), "hello");
    const context = createContext(root, {
      isDataless: async (absolutePath) => absolutePath.endsWith("report.txt"),
    });

    const listing = await icloudDriveLocalActionHandlers.list_directory!({ limit: 10 }, context);
    const metadata = (await icloudDriveLocalActionHandlers.get_file_info!({ path: "report.txt" }, context)) as {
      entry: { dataless: boolean; mimeType: string; sizeBytes: number };
    };

    expect(listing).toMatchObject({
      entries: [
        { path: "Folder", type: "directory", dataless: null },
        { path: "report.txt", type: "file", dataless: null },
      ],
      truncated: false,
      nextCursor: null,
    });
    expect(metadata.entry).toMatchObject({ dataless: true, mimeType: "text/plain", sizeBytes: 5 });
  });

  it("lists every entry beyond the 1,000-entry page limit using the advertised cursor input", async () => {
    const root = await createTemporaryDirectory("icloud-drive-pages-");
    const path = "Downloads";
    await mkdir(join(root, path));
    const paths = Array.from({ length: 1001 }, (_, i) => `${path}/file-${String(i).padStart(4, "0")}`);
    for (const child of paths) await writeFile(join(root, child), "");
    const context = createContext(root);
    const action = icloudDriveLocalActions.find((candidate) => candidate.name === "list_directory")!;
    const first = (await icloudDriveLocalActionHandlers.list_directory!(
      { path, limit: 1000 },
      context,
    )) as DirectoryPage;
    expect(first.entries).toHaveLength(1000);
    expect(first.truncated).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));

    const input = { path, limit: 1000, cursor: first.nextCursor };
    expect(validateActionInput(action, input).valid).toBe(true);
    expect(validateActionInput(action, { path, limit: 1001 }).valid).toBe(false);
    const last = (await icloudDriveLocalActionHandlers.list_directory!(input, context)) as DirectoryPage;
    expect(last).toMatchObject({ path, truncated: false, nextCursor: null });
    expect([...first.entries, ...last.entries].map((entry) => entry.path)).toEqual(paths);
  });

  it("resumes in folders-first order after the boundary entry is removed, including names that collate equally", async () => {
    const root = await createTemporaryDirectory("icloud-drive-order-");
    await mkdir(join(root, "z-folder"));
    await writeFile(join(root, "cafe"), "");
    await writeFile(join(root, "café"), "");
    await symlink("z-folder", join(root, "a-link"));
    const context = createContext(root);
    const first = (await icloudDriveLocalActionHandlers.list_directory!({ limit: 2 }, context)) as DirectoryPage;
    expect(first.entries.map((entry) => entry.path)).toEqual(["z-folder", "cafe"]);
    await rm(join(root, "cafe"));
    const last = (await icloudDriveLocalActionHandlers.list_directory!(
      { limit: 2, cursor: first.nextCursor },
      context,
    )) as DirectoryPage;
    expect(last.entries.map((entry) => entry.path.normalize())).toEqual(["café", "a-link"]);
    expect(last).toMatchObject({ truncated: false, nextCursor: null });
  });

  it("rejects invalid cursors and cursors from another directory", async () => {
    const root = await createTemporaryDirectory("icloud-drive-cursor-");
    await mkdir(join(root, "a"));
    await mkdir(join(root, "b"));
    const context = createContext(root);
    const first = (await icloudDriveLocalActionHandlers.list_directory!({ limit: 1 }, context)) as DirectoryPage;
    for (const cursor of ["invalid", first.nextCursor]) {
      await expect(
        icloudDriveLocalActionHandlers.list_directory!({ path: "a", cursor }, context),
      ).rejects.toMatchObject({
        status: 400,
      });
    }
  });

  it("continues from a folder into files even when the page size changes", async () => {
    const root = await createTemporaryDirectory("icloud-drive-folder-page-");
    await mkdir(join(root, "z-folder"));
    await writeFile(join(root, "a"), "");
    await writeFile(join(root, "b"), "");
    const context = createContext(root);
    const first = (await icloudDriveLocalActionHandlers.list_directory!({ limit: 1 }, context)) as DirectoryPage;
    expect(first.entries.map((entry) => entry.path)).toEqual(["z-folder"]);
    const input = { cursor: first.nextCursor };
    const last = await icloudDriveLocalActionHandlers.list_directory!(input, context);
    expect(last).toMatchObject({ entries: [{ path: "a" }, { path: "b" }], truncated: false, nextCursor: null });
    await expect(icloudDriveLocalActionHandlers.list_directory!(input, context)).resolves.toEqual(last);
  });

  it.each(["../secret.txt", "folder/../secret.txt", "/tmp/secret.txt", "folder//secret.txt", "folder/./secret.txt"])(
    "rejects invalid path %s",
    async (path) => {
      const root = await createTemporaryDirectory("icloud-drive-path-");
      await expect(icloudDriveLocalActionHandlers.get_file_info!({ path }, createContext(root))).rejects.toMatchObject({
        status: 400,
      });
    },
  );

  it("matches composed and decomposed names without changing returned paths", async () => {
    const root = await createTemporaryDirectory("icloud-drive-unicode-");
    const name = "Cafe\u0301.txt";
    await writeFile(join(root, name), "synthetic");
    for (const query of ["CAFÉ", "CAFE\u0301"]) {
      const result = await icloudDriveLocalActionHandlers.search_files!({ query }, createContext(root));
      expect(result).toMatchObject({ query, entries: [{ path: name }] });
    }
  });

  it("reports but never traverses or downloads symbolic links", async () => {
    const root = await createTemporaryDirectory("icloud-drive-symlink-root-");
    const outside = await createTemporaryDirectory("icloud-drive-symlink-outside-");
    await writeFile(join(outside, "outside-secret.txt"), "secret");
    await symlink(outside, join(root, "linked-folder"));
    const transitFiles = new RecordingTransitFiles(1024);
    const context = createContext(root, { transitFiles });

    const metadata = (await icloudDriveLocalActionHandlers.get_file_info!({ path: "linked-folder" }, context)) as {
      entry: { type: string };
    };
    const search = (await icloudDriveLocalActionHandlers.search_files!(
      { query: "outside-secret", limit: 10 },
      context,
    )) as { entries: unknown[] };

    expect(metadata.entry.type).toBe("symlink");
    expect(search.entries).toEqual([]);
    await expect(
      icloudDriveLocalActionHandlers.get_file_info!({ path: "linked-folder/outside-secret.txt" }, context),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      icloudDriveLocalActionHandlers.download_file!({ path: "linked-folder" }, context),
    ).rejects.toMatchObject({ status: 400 });
    expect(transitFiles.files).toHaveLength(0);
  });

  it("stores a bounded regular file in transit without modifying the source", async () => {
    const root = await createTemporaryDirectory("icloud-drive-download-");
    const sourcePath = join(root, "notes.md");
    await writeFile(sourcePath, "read only");
    const transitFiles = new RecordingTransitFiles(1024);

    const output = await icloudDriveLocalActionHandlers.download_file!(
      { path: "notes.md" },
      createContext(root, { transitFiles }),
    );

    expect(output).toEqual({
      file: {
        fileId: "transit-1",
        downloadUrl: "/api/files/transit-1",
        sizeBytes: 9,
        name: "notes.md",
        mimeType: "text/markdown",
      },
    });
    expect(await transitFiles.files[0]!.text()).toBe("read only");
    expect(await readFile(sourcePath, "utf8")).toBe("read only");
  });

  it("retries placeholder hydration and waits until the file is actually readable", async () => {
    const root = await createTemporaryDirectory("icloud-drive-hydration-");
    await writeFile(join(root, "cloud.pdf"), "hydrated");
    const transitFiles = new RecordingTransitFiles(1024);
    let dataless = true;
    let hydrationRequests = 0;
    let polls = 0;
    const context = createContext(root, {
      transitFiles,
      isDataless: async () => dataless,
      async requestHydration() {
        hydrationRequests += 1;
        if (hydrationRequests === 2) dataless = false;
      },
      async wait() {
        polls += 1;
      },
    });

    await expect(icloudDriveLocalActionHandlers.download_file!({ path: "cloud.pdf" }, context)).resolves.toMatchObject({
      file: { name: "cloud.pdf", mimeType: "application/pdf", sizeBytes: 8 },
    });
    expect(hydrationRequests).toBe(2);
    expect(polls).toBeGreaterThan(1);
  });

  it("rejects files larger than the transit limit before creating output", async () => {
    const root = await createTemporaryDirectory("icloud-drive-limit-");
    await writeFile(join(root, "large.bin"), "123456");
    const transitFiles = new RecordingTransitFiles(5);

    await expect(
      icloudDriveLocalActionHandlers.download_file!({ path: "large.bin" }, createContext(root, { transitFiles })),
    ).rejects.toMatchObject({ status: 413 });
    expect(transitFiles.files).toHaveLength(0);
  });
});

function createContext(rootPath: string, overrides: Partial<ICloudDriveActionContext> = {}): ICloudDriveActionContext {
  return {
    platform: "darwin",
    rootPath,
    isDataless: async () => false,
    requestHydration: async () => undefined,
    wait: async () => undefined,
    ...overrides,
  };
}

async function createTemporaryDirectory(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix));
  temporaryPaths.push(path);
  return path;
}

class RecordingTransitFiles implements TransitFileWriter {
  readonly files: File[] = [];
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  async create(file: File): Promise<TransitFileUpload> {
    this.files.push(file);
    const fileId = `transit-${this.files.length}`;
    return {
      fileId,
      downloadUrl: `/api/files/${fileId}`,
      sizeBytes: file.size,
      name: file.name,
      mimeType: file.type,
    };
  }

  async read(): Promise<never> {
    throw new ProviderRequestError(500, "not implemented");
  }

  async delete(): Promise<boolean> {
    return false;
  }
}
