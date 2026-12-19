import type {
  R2BucketBinding,
  R2MultipartUploadBinding,
  R2ObjectBinding,
  R2UploadedPartBinding,
} from "../cloudflare/cloudflare-bindings.ts";

import { describe, expect, it } from "vitest";
import { R2TransitFileService } from "./r2-transit-files.ts";
import { expectScopeIsolation } from "./transit-file-scope.cases.ts";
import { TransitFileError } from "./transit-file-store.ts";

describe("R2TransitFileService", () => {
  it("binds files to a scope", async () => {
    await expectScopeIsolation(createService(new MemoryR2Bucket()));
  });

  it("removes the payload when its scope marker cannot be written", async () => {
    const bucket = new MemoryR2Bucket();
    const put = bucket.put.bind(bucket);
    bucket.put = async (key, value, options) => {
      if (key.endsWith(".meta.json")) throw new Error("metadata write failed");
      return put(key, value, options);
    };
    await expect(createService(bucket).create(new File(["secret"], "s.txt"), { scope: "tenant-a" })).rejects.toThrow(
      "metadata write failed",
    );
    await expect(bucket.list({ prefix: "" })).resolves.toMatchObject({ objects: [] });
  });

  it("uploads, reads, and deletes transit files", async () => {
    const bucket = new MemoryR2Bucket();
    const service = createService(bucket);

    const upload = await service.create(new File(["hello transit"], "report.TXT", { type: "text/plain" }));
    expect(upload.fileId).toMatch(/^[a-f0-9]{32}\.txt$/);
    expect(upload.downloadUrl).toBe(`http://localhost:3000/api/files/${upload.fileId}`);
    expect(upload).toMatchObject({
      sizeBytes: 13,
      name: "report.TXT",
      mimeType: "text/plain",
    });

    const read = await service.read(upload.fileId);
    expect(read).toMatchObject({
      sizeBytes: 13,
      name: "report.TXT",
      mimeType: "text/plain",
    });
    await expect(read.file.text()).resolves.toBe("hello transit");

    const response = await service.response(upload.fileId);
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toBe("hello transit");

    await expect(service.delete(upload.fileId)).resolves.toBe(true);
    await expect(service.delete(upload.fileId)).resolves.toBe(false);
    await expect(service.read(upload.fileId)).rejects.toMatchObject({ status: 404, code: "file_not_found" });
  });

  it("rejects files over the configured limit", async () => {
    const service = createService(new MemoryR2Bucket(), { maxBytes: 4 });

    await expect(service.create(new File(["12345"], "large.bin"))).rejects.toMatchObject({
      status: 413,
      code: "file_too_large",
    });
  });

  it("treats expired files as not found", async () => {
    const service = createService(new MemoryR2Bucket(), { ttlSeconds: -1 });
    const upload = await service.create(new File(["old"], "old.txt"));

    await expect(service.read(upload.fileId)).rejects.toBeInstanceOf(TransitFileError);
    await expect(service.read(upload.fileId)).rejects.toMatchObject({ status: 404 });
  });

  it("treats malformed metadata as not found", async () => {
    const bucket = new MemoryR2Bucket();
    const service = createService(bucket);
    const upload = await service.create(new File(["broken"], "broken.txt"));
    await bucket.put(`transit/${upload.fileId}.meta.json`, "{");

    await expect(service.read(upload.fileId)).rejects.toMatchObject({ status: 404 });
  });

  it("streams small files with put and large files through multipart upload", async () => {
    const bucket = new MemoryR2Bucket();
    const service = createService(bucket, { maxBytes: 10 * 1024 * 1024 });

    const small = await service.createFromStream({
      body: new Blob(["small stream"]).stream(),
      name: "small.txt",
      mimeType: "text/plain",
    });
    expect(bucket.multipartStarts).toBe(0);
    await expect(service.read(small.fileId).then((stored) => stored.file.text())).resolves.toBe("small stream");

    const largeBytes = new Uint8Array(5 * 1024 * 1024 + 17);
    largeBytes.fill(42);
    const large = await service.createFromStream({
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(largeBytes.subarray(0, 3 * 1024 * 1024));
          controller.enqueue(largeBytes.subarray(3 * 1024 * 1024));
          controller.close();
        },
      }),
      name: "large.bin",
      mimeType: "application/octet-stream",
    });
    expect(bucket.multipartStarts).toBe(1);
    expect(bucket.uploadedPartCount).toBe(2);
    expect(bucket.multipartCompleted).toBe(1);
    expect(large.sizeBytes).toBe(largeBytes.byteLength);
    const stored = await service.read(large.fileId);
    expect(Buffer.from(await stored.file.arrayBuffer()).equals(largeBytes)).toBe(true);
  });

  it("aborts an in-flight multipart upload when a stream exceeds maxBytes", async () => {
    const bucket = new MemoryR2Bucket();
    const service = createService(bucket, { maxBytes: 6 * 1024 * 1024 });

    await expect(
      service.createFromStream({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1));
            controller.enqueue(new Uint8Array(2 * 1024 * 1024));
            controller.close();
          },
        }),
        name: "too-big.bin",
        mimeType: "application/octet-stream",
      }),
    ).rejects.toMatchObject({ status: 413, code: "file_too_large" });
    expect(bucket.multipartStarts).toBe(1);
    expect(bucket.multipartAborted).toBe(1);
    await expect(bucket.list({ prefix: "" })).resolves.toMatchObject({ objects: [] });
  });

  it("removes the completed object when writing metadata fails after multipart upload", async () => {
    const bucket = new MemoryR2Bucket();
    const put = bucket.put.bind(bucket);
    bucket.put = async (key, value, options) => {
      if (key.endsWith(".meta.json")) throw new Error("metadata write failed");
      return put(key, value, options);
    };
    const service = createService(bucket, { maxBytes: 10 * 1024 * 1024 });
    await expect(
      service.createFromStream({
        body: new Blob([new Uint8Array(5 * 1024 * 1024 + 5)]).stream(),
        name: "orphan.bin",
        mimeType: "application/octet-stream",
      }),
    ).rejects.toThrow("metadata write failed");
    expect(bucket.multipartCompleted).toBe(1);
    await expect(bucket.list({ prefix: "" })).resolves.toMatchObject({ objects: [] });
  });
});

function createService(
  bucket: MemoryR2Bucket,
  options: { ttlSeconds?: number; maxBytes?: number } = {},
): R2TransitFileService {
  return new R2TransitFileService({
    bucket,
    publicOrigin: "http://localhost:3000",
    ttlSeconds: options.ttlSeconds ?? 60,
    maxBytes: options.maxBytes ?? 1024 * 1024,
  });
}

class MemoryR2Bucket implements R2BucketBinding {
  private readonly objects = new Map<string, MemoryR2Object>();
  multipartStarts = 0;
  uploadedPartCount = 0;
  multipartCompleted = 0;
  multipartAborted = 0;

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown> {
    this.objects.set(
      key,
      new MemoryR2Object(await toArrayBuffer(value), options?.httpMetadata, options?.customMetadata),
    );
    return {};
  }

  async createMultipartUpload(
    key: string,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<R2MultipartUploadBinding> {
    this.multipartStarts += 1;
    const parts = new Map<number, Uint8Array>();
    return {
      uploadPart: async (partNumber, value) => {
        this.uploadedPartCount += 1;
        parts.set(partNumber, new Uint8Array(await toArrayBuffer(value)));
        return { partNumber, etag: `etag-${partNumber}` };
      },
      abort: async () => {
        this.multipartAborted += 1;
        parts.clear();
      },
      complete: async (uploadedParts: R2UploadedPartBinding[]) => {
        const sorted = uploadedParts.map((part) => parts.get(part.partNumber)!);
        const total = sorted.reduce((sum, chunk) => sum + chunk.byteLength, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of sorted) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        this.multipartCompleted += 1;
        this.objects.set(key, new MemoryR2Object(merged.buffer, options?.httpMetadata, options?.customMetadata));
        return {};
      },
    };
  }

  async get(key: string): Promise<R2ObjectBinding | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(options?: { prefix?: string; cursor?: string }) {
    return {
      objects: [...this.objects.keys()].filter((key) => key.startsWith(options?.prefix ?? "")).map((key) => ({ key })),
      truncated: false,
    };
  }
}

class MemoryR2Object implements R2ObjectBinding {
  readonly body: ReadableStream;
  readonly httpMetadata?: { contentType?: string };
  readonly customMetadata?: Record<string, string>;

  private readonly bytes: ArrayBuffer;

  constructor(bytes: ArrayBuffer, httpMetadata?: { contentType?: string }, customMetadata?: Record<string, string>) {
    this.bytes = bytes;
    this.body = new Blob([bytes]).stream();
    this.httpMetadata = httpMetadata;
    this.customMetadata = customMetadata;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytes.slice(0);
  }
}

async function toArrayBuffer(
  value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob,
): Promise<ArrayBuffer> {
  if (typeof value === "string") {
    return new TextEncoder().encode(value).buffer;
  }
  if (value instanceof Blob) {
    return await value.arrayBuffer();
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return new Uint8Array(bytes).buffer;
  }

  return await new Response(value).arrayBuffer();
}
