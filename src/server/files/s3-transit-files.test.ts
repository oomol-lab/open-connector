import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createS3TransitClient, S3TransitFileService } from "./s3-transit-files.ts";
import { expectScopeIsolation } from "./transit-file-scope.cases.ts";

describe("S3TransitFileService", () => {
  it("binds files to a scope", async () => {
    await expectScopeIsolation(createService(new MemoryS3().client));
  });

  it("shares transit files across service instances", async () => {
    const storage = new MemoryS3();
    const first = createService(storage.client);
    const second = createService(storage.client);

    const upload = await first.create(new File(["hello transit"], "report.TXT", { type: "text/plain" }));
    expect(upload.fileId).toMatch(/^[a-f0-9]{32}\.txt$/);
    expect(upload.downloadUrl).toBe(`http://localhost:3000/api/files/${upload.fileId}`);
    expect(upload).toMatchObject({
      sizeBytes: 13,
      name: "report.TXT",
      mimeType: "text/plain",
    });
    expect([...storage.objects.keys()]).toEqual([`transit/${upload.fileId}`]);

    const read = await second.read(upload.fileId);
    expect(read).toMatchObject({
      sizeBytes: 13,
      name: "report.TXT",
      mimeType: "text/plain",
    });
    await expect(read.file.text()).resolves.toBe("hello transit");

    const response = await second.response(upload.fileId);
    expect(response.headers.get("content-length")).toBe("13");
    expect(response.headers.get("content-type")).toBe("text/plain");
    await expect(response.text()).resolves.toBe("hello transit");

    await expect(second.delete(upload.fileId)).resolves.toBe(true);
    await expect(first.delete(upload.fileId)).resolves.toBe(false);
    await expect(first.read(upload.fileId)).rejects.toMatchObject({ status: 404, code: "file_not_found" });
  });

  it("streams a staged file into S3 with its known content length", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client);
    const root = await mkdtemp(join(tmpdir(), "connect-s3-transit-"));
    const path = join(root, "upload.tmp");
    await writeFile(path, "staged payload");

    try {
      const upload = await service.createFromPath({
        path,
        sizeBytes: 14,
        name: "report.txt",
        mimeType: "text/plain",
      });

      const objectPut = storage.send.mock.calls
        .map(([command]) => command)
        .find((command) => command instanceof PutObjectCommand && command.input.Key === `transit/${upload.fileId}`);
      expect(objectPut).toBeInstanceOf(PutObjectCommand);
      if (!(objectPut instanceof PutObjectCommand)) {
        throw new Error("Object upload command was not sent.");
      }
      expect(objectPut.input.Body).toBeInstanceOf(Readable);
      expect(objectPut.input.ContentLength).toBe(14);
      await expect(service.read(upload.fileId).then((stored) => stored.file.text())).resolves.toBe("staged payload");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects files over the configured limit", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client, { maxBytes: 4 });

    await expect(service.create(new File(["12345"], "large.bin"))).rejects.toMatchObject({
      status: 413,
      code: "file_too_large",
    });
    expect(storage.objects.size).toBe(0);
  });

  it("deletes expired files when they are read", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client, { ttlSeconds: -1 });
    const upload = await service.create(new File(["old"], "old.txt"));

    await expect(service.read(upload.fileId)).rejects.toMatchObject({ status: 404, code: "file_not_found" });
    expect(storage.objects.size).toBe(0);
  });

  it("stores and restores a Unicode file name from S3 object metadata", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client);
    const upload = await service.create(new File(["invoice"], "发票.pdf", { type: "application/pdf" }));

    expect(storage.objects.size).toBe(1);
    await expect(service.read(upload.fileId).then((stored) => stored.name)).resolves.toBe("发票.pdf");
  });

  it("rejects malformed file ids without touching S3", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client);

    await expect(service.read("../secret")).rejects.toMatchObject({ status: 404, code: "file_not_found" });
    await expect(service.delete("transit/evil")).rejects.toMatchObject({ status: 404, code: "file_not_found" });
    expect(storage.send).not.toHaveBeenCalled();
  });

  it("streams small files with PutObject and large files with multipart upload", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client, { maxBytes: 10 * 1024 * 1024 });

    const small = await service.createFromStream({
      body: new Blob(["small stream"]).stream(),
      name: "small.txt",
      mimeType: "text/plain",
    });
    expect(storage.send.mock.calls.some(([command]) => command instanceof CreateMultipartUploadCommand)).toBe(false);
    await expect(service.read(small.fileId).then((stored) => stored.file.text())).resolves.toBe("small stream");

    const largeBytes = new Uint8Array(5 * 1024 * 1024 + 21);
    largeBytes.fill(7);
    const large = await service.createFromStream({
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(largeBytes.subarray(0, 3 * 1024 * 1024));
          controller.enqueue(largeBytes.subarray(3 * 1024 * 1024));
          controller.close();
        },
      }),
      name: "大文件.bin",
      mimeType: "application/octet-stream",
      scope: "tenant-a",
    });
    expect(storage.send.mock.calls.filter(([command]) => command instanceof CreateMultipartUploadCommand)).toHaveLength(
      1,
    );
    expect(storage.send.mock.calls.filter(([command]) => command instanceof UploadPartCommand)).toHaveLength(2);
    expect(
      storage.send.mock.calls.filter(([command]) => command instanceof CompleteMultipartUploadCommand),
    ).toHaveLength(1);
    expect(large.sizeBytes).toBe(largeBytes.byteLength);
    const stored = await service.read(large.fileId, { scope: "tenant-a" });
    expect(stored.name).toBe("大文件.bin");
    expect(Buffer.from(await stored.file.arrayBuffer()).equals(largeBytes)).toBe(true);
  });

  it("aborts an in-flight S3 multipart upload when a stream exceeds maxBytes", async () => {
    const storage = new MemoryS3();
    const service = createService(storage.client, { maxBytes: 6 * 1024 * 1024 });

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
    expect(storage.send.mock.calls.filter(([command]) => command instanceof AbortMultipartUploadCommand)).toHaveLength(
      1,
    );
    expect(storage.objects.size).toBe(0);
  });
});

describe("createS3TransitClient", () => {
  it("configures the client from the server settings and keeps checksums opt-in", async () => {
    const client = createS3TransitClient({
      region: "eu-west-1",
      endpoint: "http://127.0.0.1:9000",
      forcePathStyle: true,
      credentials: { accessKeyId: "id", secretAccessKey: "secret", sessionToken: "token" },
    });

    try {
      await expect(client.config.region()).resolves.toBe("eu-west-1");
      expect(client.config.forcePathStyle).toBe(true);
      await expect(client.config.endpoint?.()).resolves.toMatchObject({ hostname: "127.0.0.1", port: 9000 });
      await expect(client.config.credentials()).resolves.toMatchObject({
        accessKeyId: "id",
        secretAccessKey: "secret",
        sessionToken: "token",
      });
      await expect(client.config.requestChecksumCalculation()).resolves.toBe("WHEN_REQUIRED");
      await expect(client.config.responseChecksumValidation()).resolves.toBe("WHEN_REQUIRED");
    } finally {
      client.destroy();
    }
  });

  it("leaves endpoint and credentials to the SDK defaults when they are not configured", () => {
    const client = createS3TransitClient({ region: "us-east-1", forcePathStyle: false });

    try {
      expect(client.config.endpoint).toBeUndefined();
      expect(client.config.forcePathStyle).toBe(false);
    } finally {
      client.destroy();
    }
  });
});

function createService(
  client: S3Client,
  options: { ttlSeconds?: number; maxBytes?: number } = {},
): S3TransitFileService {
  return new S3TransitFileService({
    client,
    bucket: "transit-files",
    publicOrigin: "http://localhost:3000",
    ttlSeconds: options.ttlSeconds ?? 60,
    maxBytes: options.maxBytes ?? 1024 * 1024,
  });
}

class MemoryS3 {
  readonly objects = new Map<string, MemoryS3Object>();
  private readonly multiparts = new Map<
    string,
    { key: string; contentType?: string; metadata?: Record<string, string>; parts: Map<number, Uint8Array> }
  >();
  private nextUploadId = 1;
  readonly client = new S3Client({
    region: "us-east-1",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  });
  readonly send = vi.fn(async (command: object): Promise<object> => {
    if (command instanceof PutObjectCommand) {
      this.objects.set(command.input.Key!, {
        bytes: await bytes(command.input.Body),
        contentType: command.input.ContentType,
        metadata: command.input.Metadata,
        lastModified: new Date(),
      });
      return {};
    }
    if (command instanceof CreateMultipartUploadCommand) {
      const uploadId = `upload-${this.nextUploadId++}`;
      this.multiparts.set(uploadId, {
        key: command.input.Key!,
        contentType: command.input.ContentType,
        metadata: command.input.Metadata,
        parts: new Map(),
      });
      return { UploadId: uploadId };
    }
    if (command instanceof UploadPartCommand) {
      const multipart = this.multiparts.get(command.input.UploadId!)!;
      multipart.parts.set(command.input.PartNumber!, await bytes(command.input.Body));
      return { ETag: `"etag-${command.input.PartNumber}"` };
    }
    if (command instanceof CompleteMultipartUploadCommand) {
      const multipart = this.multiparts.get(command.input.UploadId!)!;
      const chunks = (command.input.MultipartUpload?.Parts ?? []).map((part) => multipart.parts.get(part.PartNumber!)!);
      const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
      const merged = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      this.objects.set(multipart.key, {
        bytes: merged,
        contentType: multipart.contentType,
        metadata: multipart.metadata,
        lastModified: new Date(),
      });
      this.multiparts.delete(command.input.UploadId!);
      return {};
    }
    if (command instanceof AbortMultipartUploadCommand) {
      this.multiparts.delete(command.input.UploadId!);
      return {};
    }
    if (command instanceof GetObjectCommand) {
      const value = this.objects.get(command.input.Key!);
      if (!value) {
        throw notFound();
      }
      return {
        Body: body(value.bytes),
        ContentLength: value.bytes.byteLength,
        ContentType: value.contentType,
        LastModified: value.lastModified,
        Metadata: value.metadata,
      };
    }
    if (command instanceof HeadObjectCommand) {
      const value = this.objects.get(command.input.Key!);
      if (!value) {
        throw notFound();
      }
      return { Metadata: value.metadata };
    }
    if (command instanceof ListObjectsV2Command) {
      return {
        Contents: [...this.objects.keys()]
          .filter((key) => key.startsWith(command.input.Prefix ?? ""))
          .map((key) => ({ Key: key })),
        IsTruncated: false,
      };
    }
    if (command instanceof DeleteObjectCommand) {
      this.objects.delete(command.input.Key!);
      return {};
    }
    throw new Error(`Unexpected S3 command: ${command.constructor.name}`);
  });

  constructor() {
    this.client.send = this.send as typeof this.client.send;
  }
}

interface MemoryS3Object {
  bytes: Uint8Array;
  contentType?: string;
  metadata?: Record<string, string>;
  lastModified: Date;
}

async function bytes(value: unknown): Promise<Uint8Array> {
  if (typeof value === "string") {
    return new TextEncoder().encode(value);
  }
  if (value instanceof Uint8Array) {
    return Uint8Array.from(value);
  }
  if (value instanceof Readable) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of value) {
      chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : Uint8Array.from(chunk));
    }
    const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
    const output = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  }
  throw new TypeError("Unexpected S3 body.");
}

function body(value: Uint8Array): {
  transformToByteArray(): Promise<Uint8Array>;
  transformToString(): Promise<string>;
  transformToWebStream(): ReadableStream;
} {
  return {
    async transformToByteArray() {
      return Uint8Array.from(value);
    },
    async transformToString() {
      return new TextDecoder().decode(value);
    },
    transformToWebStream() {
      return new Blob([Uint8Array.from(value)]).stream();
    },
  };
}

function notFound(): S3ServiceException {
  return new S3ServiceException({
    name: "NoSuchKey",
    $fault: "client",
    $metadata: { httpStatusCode: 404 },
  });
}
