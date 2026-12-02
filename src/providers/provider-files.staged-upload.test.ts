import type { TransitFileStore } from "../core/types.ts";

import { describe, expect, it, vi } from "vitest";
import { withStagedUploadSource } from "./provider-files.ts";

function fixture() {
  const files = new Map<string, File>();
  const remove = vi.fn(async (id: string) => files.delete(id));
  const create = vi.fn(async (file: File) => {
    files.set("staged", file);
    return {
      fileId: "staged",
      downloadUrl: "https://example.com/staged",
      sizeBytes: file.size,
      name: file.name,
      mimeType: file.type,
    };
  });
  const store: TransitFileStore = {
    maxBytes: 32,
    create,
    read: async (id) => {
      const file = files.get(id)!;
      return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
    },
    delete: remove,
  };
  return { store, remove, files };
}

describe("staged provider uploads", () => {
  it("provides the measured stream and removes it after successful upload", async () => {
    const f = fixture();
    const result = await withStagedUploadSource(
      { url: "https://8.8.8.8/file", fieldName: "fileUrl", maximumBytes: 16 },
      { fetcher: async () => new Response("payload"), transitFiles: f.store },
      async (file) => {
        expect(file.size).toBe(7);
        return await new Response(file.body).text();
      },
    );
    expect(result).toBe("payload");
    expect(f.files.size).toBe(0);
    expect(f.remove).toHaveBeenCalledWith("staged");
  });
  it("removes staged bytes when the upstream upload fails", async () => {
    const f = fixture();
    const failure = new Error("upstream rejected upload");
    await expect(
      withStagedUploadSource(
        { url: "https://8.8.8.8/file", fieldName: "fileUrl", maximumBytes: 16 },
        { fetcher: async () => new Response("payload"), transitFiles: f.store },
        async () => {
          throw failure;
        },
      ),
    ).rejects.toBe(failure);
    expect(f.files.size).toBe(0);
    expect(f.remove).toHaveBeenCalledOnce();
  });
  it("enforces the provider limit even without a content-length header", async () => {
    const f = fixture();
    const upload = vi.fn();
    await expect(
      withStagedUploadSource(
        { url: "https://8.8.8.8/file", fieldName: "fileUrl", maximumBytes: 3 },
        { fetcher: async () => new Response("payload"), transitFiles: f.store },
        upload,
      ),
    ).rejects.toThrow();
    expect(upload).not.toHaveBeenCalled();
    expect(f.files.size).toBe(0);
  });
  it("rejects private content URLs before fetching or storing", async () => {
    const f = fixture();
    const fetcher = vi.fn();
    await expect(
      withStagedUploadSource(
        { url: "http://127.0.0.1/file", fieldName: "fileUrl", maximumBytes: 16 },
        { fetcher, transitFiles: f.store },
        vi.fn(),
      ),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.files.size).toBe(0);
  });
});

it.each([false, true])("preserves the upload outcome when cleanup fails (upload failed: %s)", async (fails) => {
  const f = fixture();
  f.remove.mockRejectedValue(new Error("storage unavailable"));
  const failure = new Error("upload rejected");
  const result = withStagedUploadSource(
    { url: "https://8.8.8.8/file", fieldName: "fileUrl", maximumBytes: 16 },
    { fetcher: async () => new Response("payload"), transitFiles: f.store },
    async () => {
      if (fails) throw failure;
      return "uploaded";
    },
  );
  if (fails) await expect(result).rejects.toBe(failure);
  else await expect(result).resolves.toBe("uploaded");
  expect(f.remove).toHaveBeenCalledOnce();
});
