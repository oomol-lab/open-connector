import type { TransitFileStore } from "../core/types.ts";

import { describe, expect, it, vi } from "vitest";
import { transitFileResponse } from "../server/files/transit-file-store.ts";
import {
  createStreamingMultipartBody,
  fetchTransitUpload,
  fetchUploadWithRedirects,
  readTransitFileInput,
  transitUploadChunks,
  uploadProviderUrlToTransitFile,
  withStagedUploadSource,
  withTransitUploadSource,
  withUploadSource,
} from "./provider-files.ts";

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

describe("scoped transit uploads", () => {
  it("keeps stored names intact even when the download header replaces unsafe ASCII characters", async () => {
    const { store } = fixture();
    const name = 'a"b\\c.txt';
    store.response = async () => transitFileResponse("hello", { name, mimeType: "text/plain", sizeBytes: 5 });
    await withTransitUploadSource({ fileId: "mine" }, { transitFiles: store }, async (source) => {
      expect(source.name).toBe(name);
    });
    await withTransitUploadSource({ fileId: "mine", name: "override.txt" }, { transitFiles: store }, async (source) => {
      expect(source.name).toBe("override.txt");
    });
  });

  it("streams the original UTF-8 filename, reopens on redirect and never removes the caller's file", async () => {
    const { store, remove } = fixture();
    store.response = vi.fn(
      async () =>
        new Response("hello", {
          headers: {
            "content-length": "5",
            "content-disposition": "attachment; filename=\"_.txt\"; filename*=UTF-8''%E6%96%87.txt",
          },
        }),
    );
    const received: string[] = [];
    await withTransitUploadSource({ fileId: "mine" }, { transitFiles: store }, async (source) => {
      expect(source.name).toBe("文.txt");
      if (!(source.body instanceof ReadableStream)) throw new Error("Expected a stream");
      await fetchTransitUpload(
        async (_url, init) => {
          expect(new Headers(init?.headers).get("content-length")).toBe("5");
          received.push(await new Response(init?.body).text());
          return received.length === 1 ? Response.redirect("https://8.8.4.4/upload", 307) : new Response();
        },
        "https://8.8.8.8/upload",
        { method: "POST" },
        {
          initialBody: source.body,
          openBody: source.openBody,
          sizeBytes: source.sizeBytes,
        },
      );
    });
    expect(received).toEqual(["hello", "hello"]);
    expect(store.response).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each(["4", "6"])("rejects a transit stream that disagrees with its declared length %s", async (length) => {
    const { store } = fixture();
    store.response = async () => new Response("hello", { headers: { "content-length": length } });
    await expect(
      withTransitUploadSource({ fileId: "mine" }, { transitFiles: store }, async (source) =>
        Array.fromAsync(transitUploadChunks(source)),
      ),
    ).rejects.toThrow("recorded size");
  });

  it("cancels a stalled read when the action is aborted", async () => {
    const { store } = fixture();
    const cancel = vi.fn();
    const controller = new AbortController();
    store.response = async () => new Response(new ReadableStream({ cancel }), { headers: { "content-length": "1" } });
    await withTransitUploadSource({ fileId: "mine" }, { transitFiles: store }, async (source) => {
      const pending = transitUploadChunks(source, controller.signal).next();
      controller.abort(new Error("cancelled"));
      await expect(pending).rejects.toThrow("cancelled");
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels unused streams and rejects a changed length on replay", async () => {
    const { store } = fixture();
    const cancel = vi.fn();
    let size = 0;
    store.response = async () =>
      new Response(new ReadableStream({ cancel }), { headers: { "content-length": String(++size) } });
    await expect(
      withTransitUploadSource({ fileId: "mine" }, { transitFiles: store }, (source) => source.openBody()),
    ).rejects.toThrow("size changed");
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});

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

describe("provider file streaming helpers", () => {
  it("streams uploadProviderUrlToTransitFile through createFromStream when supported", async () => {
    const create = vi.fn();
    const createFromStream = vi.fn(
      async (file: { body: ReadableStream<Uint8Array>; name: string; mimeType: string }) => {
        const text = await new Response(file.body).text();
        return {
          fileId: "streamed",
          downloadUrl: "https://example.com/streamed",
          sizeBytes: text.length,
          name: file.name,
          mimeType: file.mimeType,
        };
      },
    );
    const store: TransitFileStore = {
      maxBytes: 64,
      create,
      createFromStream,
      read: async () => {
        throw new Error("unused");
      },
      delete: async () => false,
    };

    const result = await uploadProviderUrlToTransitFile(
      { url: "https://8.8.8.8/report.pdf", name: "report.pdf", source: "Test" },
      {
        fetcher: async () => new Response("hello stream", { headers: { "content-type": "Application/PDF" } }),
        transitFiles: store,
      },
    );

    expect(createFromStream).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(result).toEqual({
      fileId: "streamed",
      downloadUrl: "https://example.com/streamed",
      sizeBytes: 12,
      name: "report.pdf",
      mimeType: "application/pdf",
    });
  });

  it("wraps stored transit files lazily when name or mimeType is overridden", async () => {
    const storedFile = new File(["hello"], "original.bin", { type: "application/octet-stream" });
    const arrayBufferSpy = vi.spyOn(storedFile, "arrayBuffer");
    const store: TransitFileStore = {
      maxBytes: 64,
      create: async () => {
        throw new Error("unused");
      },
      read: async () => ({
        file: storedFile,
        sizeBytes: storedFile.size,
        name: storedFile.name,
        mimeType: storedFile.type,
      }),
      delete: async () => false,
    };

    const input = await readTransitFileInput(
      { fileId: "f1", name: "renamed.txt", mimeType: "text/plain" },
      { transitFiles: store },
    );

    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(input.file.name).toBe("renamed.txt");
    expect(input.file.type).toBe("text/plain");
    expect(await input.file.text()).toBe("hello");
  });

  it("streams withUploadSource only when transitFiles implements createFromStream", async () => {
    const streamedFiles = new Map<string, File>();
    const streamingStore: TransitFileStore = {
      maxBytes: 100 * 1024 * 1024,
      create: vi.fn(async () => {
        throw new Error("should not buffer when createFromStream exists");
      }),
      createFromStream: vi.fn(async (file: { body: ReadableStream<Uint8Array>; name: string; mimeType: string }) => {
        const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
        const stored = new File([bytes], file.name, { type: file.mimeType });
        streamedFiles.set("staged", stored);
        return {
          fileId: "staged",
          downloadUrl: "https://example.com/staged",
          sizeBytes: stored.size,
          name: stored.name,
          mimeType: stored.type,
        };
      }),
      read: async (id) => {
        const file = streamedFiles.get(id)!;
        return { file, sizeBytes: file.size, name: file.name, mimeType: file.type };
      },
      delete: async (id) => streamedFiles.delete(id),
    };
    const streamed = await withUploadSource(
      { url: "https://8.8.8.8/file", fieldName: "fileUrl" },
      { fetcher: async () => new Response("streamed-body"), transitFiles: streamingStore },
      async (source) => {
        expect(source.body).toBeInstanceOf(ReadableStream);
        expect(source.size).toBe(13);
        return await new Response(source.body).text();
      },
    );
    expect(streamed).toBe("streamed-body");
    expect(streamingStore.createFromStream).toHaveBeenCalledOnce();
    expect(streamedFiles.size).toBe(0);

    const nonStreamingStore: TransitFileStore = {
      maxBytes: 100 * 1024 * 1024,
      create: vi.fn(async () => {
        throw new Error("should not stage onto non-streaming backend");
      }),
      read: async () => {
        throw new Error("unused");
      },
      delete: async () => false,
    };
    const nonStreamingFallback = await withUploadSource(
      { url: "https://8.8.8.8/file", fieldName: "fileUrl" },
      { fetcher: async () => new Response("direct-buffer"), transitFiles: nonStreamingStore },
      async (source) => {
        expect(source.body).toBeInstanceOf(Uint8Array);
        expect(source.size).toBe(13);
        return new TextDecoder().decode(source.body as Uint8Array);
      },
    );
    expect(nonStreamingFallback).toBe("direct-buffer");
    expect(nonStreamingStore.create).not.toHaveBeenCalled();

    await expect(
      withUploadSource(
        { url: "https://8.8.8.8/empty", fieldName: "fileUrl" },
        { fetcher: async () => new Response("") },
        vi.fn(),
      ),
    ).rejects.toThrow("fileUrl returned an empty file");
  });

  it("times out stalled staged source downloads", async () => {
    const f = fixture();
    await expect(
      withStagedUploadSource(
        { url: "https://8.8.8.8/slow", fieldName: "fileUrl", maximumBytes: 16, timeoutMs: 25 },
        {
          transitFiles: f.store,
          fetcher: (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
            }),
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ status: 504, message: "fileUrl request timed out" });
  });

  it("allows empty sources when allowEmpty is enabled", async () => {
    const f = fixture();
    const res = await withUploadSource(
      { url: "https://8.8.8.8/empty", fieldName: "sourceUrl", allowEmpty: true },
      { fetcher: async () => new Response("") },
      async (source) => source.size,
    );
    expect(res).toBe(0);

    const staged = await withStagedUploadSource(
      { url: "https://8.8.8.8/empty", fieldName: "sourceUrl", maximumBytes: 16, allowEmpty: true },
      { fetcher: async () => new Response(""), transitFiles: f.store },
      async (source) => source.size,
    );
    expect(staged).toBe(0);

    const stagedNoContent = await withStagedUploadSource(
      { url: "https://8.8.8.8/empty-204", fieldName: "sourceUrl", maximumBytes: 16, allowEmpty: true },
      { fetcher: async () => new Response(null, { status: 204 }), transitFiles: f.store },
      async (source) => source.size,
    );
    expect(stagedNoContent).toBe(0);

    await expect(
      withStagedUploadSource(
        { url: "https://8.8.8.8/empty-204", fieldName: "sourceUrl", maximumBytes: 16 },
        { fetcher: async () => new Response(null, { status: 204 }), transitFiles: f.store },
        vi.fn(),
      ),
    ).rejects.toThrow("sourceUrl download failed with HTTP 204");
  });

  it.each([301, 302, 307, 308])(
    "reopens stream bodies across %i PUT redirects and strips unsafe cross-origin headers",
    async (status) => {
      const seen: Array<{ url: string; auth: string | null; body: string }> = [];
      const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const body = init?.body ? await new Response(init.body as BodyInit).text() : "";
        seen.push({ url: String(url), auth: headers.get("authorization"), body });
        if (seen.length === 1) {
          return new Response(null, { status, headers: { location: "https://other.example/upload" } });
        }
        return new Response("ok", { status: 200 });
      });

      const response = await fetchUploadWithRedirects(
        fetcher as unknown as typeof fetch,
        "https://first.example/upload",
        { method: "PUT", headers: { "authorization": "Bearer secret", "content-type": "text/plain" } },
        async () => new Response("replayed-stream").body!,
        15,
        new Response("replayed-stream").body!,
      );

      expect(response.status).toBe(200);
      expect(seen).toEqual([
        { url: "https://first.example/upload", auth: "Bearer secret", body: "replayed-stream" },
        { url: "https://other.example/upload", auth: null, body: "replayed-stream" },
      ]);
    },
  );

  it("streams exact-length multipart bodies and reopens file streams on replay", async () => {
    const openBody = vi.fn(async () => new Response("file-bytes").body!);
    const multipart = createStreamingMultipartBody(
      {
        name: "file",
        fileName: 'report "1"\r\n.txt',
        contentType: "text/plain\r\nX-Injected: bad",
        body: new Response("file-bytes").body!,
        openBody,
        size: 10,
      },
      [
        { name: "note", value: "hello" },
        { name: "tags", value: "a,b" },
      ],
    );

    const firstBytes = new Uint8Array(await new Response(await multipart.openBody()).arrayBuffer());
    expect(firstBytes.byteLength).toBe(multipart.contentLength);
    expect(openBody).not.toHaveBeenCalled();
    const firstForm = await new Response(firstBytes, { headers: { "content-type": multipart.contentType } }).formData();
    expect(firstForm.get("note")).toBe("hello");
    expect(firstForm.get("tags")).toBe("a,b");
    const uploaded = firstForm.get("file") as File;
    expect(uploaded.name).toBe('report "1"\r\n.txt');
    expect(uploaded.type).toBe("text/plain");
    expect(await uploaded.text()).toBe("file-bytes");

    const secondBytes = new Uint8Array(await new Response(await multipart.openBody()).arrayBuffer());
    expect(secondBytes.byteLength).toBe(multipart.contentLength);
    expect(openBody).toHaveBeenCalledOnce();
    const secondForm = await new Response(secondBytes, {
      headers: { "content-type": multipart.contentType },
    }).formData();
    expect(await (secondForm.get("file") as File).text()).toBe("file-bytes");
  });

  it("completes multipart bodies with empty byte arrays and zero-length stream chunks", async () => {
    const emptyMultipart = createStreamingMultipartBody(
      {
        name: "file",
        fileName: "empty.txt",
        contentType: "text/plain",
        body: new Uint8Array(0),
        openBody: async () => new Uint8Array(0),
        size: 0,
      },
      [{ name: "note", value: "empty" }],
    );
    const emptyBytes = new Uint8Array(await new Response(await emptyMultipart.openBody()).arrayBuffer());
    expect(emptyBytes.byteLength).toBe(emptyMultipart.contentLength);
    const emptyForm = await new Response(emptyBytes, {
      headers: { "content-type": emptyMultipart.contentType },
    }).formData();
    expect(emptyForm.get("note")).toBe("empty");
    expect(await (emptyForm.get("file") as File).text()).toBe("");

    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(0));
        controller.enqueue(new TextEncoder().encode("ab"));
        controller.enqueue(new Uint8Array(0));
        controller.enqueue(new TextEncoder().encode("c"));
        controller.enqueue(new Uint8Array(0));
        controller.close();
      },
    });
    const chunkedMultipart = createStreamingMultipartBody({
      name: "file",
      fileName: "chunked.txt",
      contentType: "text/plain",
      body: chunkedStream,
      openBody: async () => new Response("abc").body!,
      size: 3,
    });
    const chunkedBytes = new Uint8Array(await new Response(await chunkedMultipart.openBody()).arrayBuffer());
    expect(chunkedBytes.byteLength).toBe(chunkedMultipart.contentLength);
    const chunkedForm = await new Response(chunkedBytes, {
      headers: { "content-type": chunkedMultipart.contentType },
    }).formData();
    expect(await (chunkedForm.get("file") as File).text()).toBe("abc");

    const zeroOnlyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(0));
        controller.close();
      },
    });
    const zeroOnlyMultipart = createStreamingMultipartBody({
      name: "file",
      fileName: "zero.txt",
      contentType: "text/plain",
      body: zeroOnlyStream,
      openBody: async () => new Uint8Array(0),
      size: 0,
    });
    const zeroOnlyBytes = new Uint8Array(await new Response(await zeroOnlyMultipart.openBody()).arrayBuffer());
    expect(zeroOnlyBytes.byteLength).toBe(zeroOnlyMultipart.contentLength);
    const zeroOnlyForm = await new Response(zeroOnlyBytes, {
      headers: { "content-type": zeroOnlyMultipart.contentType },
    }).formData();
    expect(await (zeroOnlyForm.get("file") as File).text()).toBe("");
  });

  it("cancels cleanly during a pending multipart file read", async () => {
    let cancelInner: (() => void) | undefined;
    const pendingFile = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {});
      },
      cancel() {
        cancelInner?.();
      },
    });
    const cancelled = new Promise<void>((resolve) => {
      cancelInner = resolve;
    });
    const multipart = createStreamingMultipartBody({
      name: "file",
      fileName: "slow.txt",
      contentType: "text/plain",
      body: pendingFile,
      openBody: async () => pendingFile,
      size: 5,
    });

    const reader = (await multipart.openBody()).getReader();
    // Drain the preamble so the next pull awaits the inner pending read.
    await reader.read();
    const pendingRead = reader.read();
    await expect(reader.cancel("aborted")).resolves.toBeUndefined();
    await cancelled;
    await expect(pendingRead).resolves.toEqual({ done: true, value: undefined });
  });

  it("wraps multipart streams in FixedLengthStream when the runtime provides it", async () => {
    const expectedLengths: number[] = [];
    class FakeFixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
      constructor(length: number) {
        super();
        expectedLengths.push(length);
      }
    }
    vi.stubGlobal("FixedLengthStream", FakeFixedLengthStream);
    try {
      const multipart = createStreamingMultipartBody({
        name: "file",
        fileName: "a.txt",
        contentType: "text/plain",
        body: new Response("abc").body!,
        openBody: async () => new Response("abc").body!,
        size: 3,
      });
      const bytes = new Uint8Array(await new Response(await multipart.openBody()).arrayBuffer());
      expect(expectedLengths).toEqual([multipart.contentLength]);
      expect(bytes.byteLength).toBe(multipart.contentLength);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
