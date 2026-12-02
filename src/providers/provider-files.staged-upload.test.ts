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
  it("cancels a pending source read through the context signal", async () => {
    const f = fixture();
    const controller = new AbortController();
    const failure = new Error("execution cancelled");
    const cancel = vi.fn();
    const upload = vi.fn();
    const result = withStagedUploadSource(
      { url: "https://8.8.8.8/file", fieldName: "fileUrl", maximumBytes: 16 },
      {
        signal: controller.signal,
        transitFiles: f.store,
        fetcher: async (_url, init) => {
          expect(init?.signal).toBe(controller.signal);
          return new Response(
            new ReadableStream(
              {
                pull() {
                  controller.abort(failure);
                },
                cancel,
              },
              { highWaterMark: 0 },
            ),
          );
        },
      },
      upload,
    );
    await expect(result).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalled();
    expect(f.store.create).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("uploads from the storage response without materializing a File", async () => {
    const f = fixture();
    f.store.read = vi.fn();
    f.store.response = async () => new Response("payload");
    f.store.createFromStream = async (source) => {
      const content = await new Response(source.body).text();
      expect(content).toBe("payload");
      return {
        fileId: "streamed",
        downloadUrl: "https://example.com/file",
        sizeBytes: 7,
        name: source.name,
        mimeType: source.mimeType,
      };
    };
    const result = await withStagedUploadSource(
      { url: "https://8.8.8.8/file", fieldName: "fileUrl", maximumBytes: 16 },
      { fetcher: async () => new Response("payload"), transitFiles: f.store },
      async (file) => new Response(file.body).text(),
    );
    expect(result).toBe("payload");
    expect(f.store.create).not.toHaveBeenCalled();
    expect(f.store.read).not.toHaveBeenCalled();
    expect(f.remove).toHaveBeenCalledWith("streamed");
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
