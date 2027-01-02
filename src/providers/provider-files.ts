import type { TransitFileUpload, TransitFileWriter } from "../core/types.ts";
import type { ProviderRequestContext } from "./provider-runtime.ts";

import { optionalRecord, optionalString, requiredString } from "../core/cast.ts";
import { fetchWithReplayableBody } from "../core/guarded-fetch.ts";
import { parseContentLength, readBoundedResponseBytes, storeResponseInTransit } from "../core/request.ts";
import {
  ProviderRequestError,
  createProviderFetch,
  createProviderTimeout,
  isAbortLikeError,
  isAbortSignalError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  runProviderRequest,
} from "./provider-runtime.ts";

const defaultUploadSourceMaxBytes = 20 * 1024 * 1024;

interface TransitFileContext {
  transitFiles?: TransitFileWriter;
}

interface FileTransferContext extends ProviderRequestContext, TransitFileContext {}

export interface ProviderTransitFile {
  fileId: string;
  downloadUrl: string;
  sizeBytes: number;
  name: string;
  mimeType: string;
}

interface ProviderInputFile {
  fileId: string;
  file: File;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

interface UploadSourceInput {
  url: string;
  fetcher: typeof fetch;
  fieldName: string;
  maximumBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Download an upload source through public-only egress with a bounded body. */
export async function downloadUploadSource(
  input: UploadSourceInput,
): Promise<{ bytes: Uint8Array; contentType?: string }> {
  return runProviderRequest(
    { label: input.fieldName, timeoutMs: input.timeoutMs ?? 15_000, signal: input.signal },
    async (signal) => {
      const response = await createProviderFetch({ fetch: input.fetcher })(input.url, { signal });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw providerInputError(`${input.fieldName} download failed with HTTP ${response.status}`);
      }
      const bytes = await readBoundedResponseBytes(response, {
        maxBytes: input.maximumBytes ?? defaultUploadSourceMaxBytes,
        fieldName: input.fieldName,
        createError: providerInputError,
        signal,
      });
      return { bytes, contentType: response.headers.get("content-type") ?? undefined };
    },
  );
}

/**
 * Store a provider-hosted file in the local transit file service when enabled.
 */
export async function uploadProviderUrlToTransitFile(
  input: {
    url: string;
    name: string;
    source: string;
  },
  context: FileTransferContext,
): Promise<ProviderTransitFile | null> {
  if (!context.transitFiles) {
    return null;
  }
  const transitFiles = context.transitFiles;

  let response: Response;
  try {
    response = await context.fetcher(input.url, {
      headers: {
        "accept": "*/*",
        "user-agent": providerUserAgent,
      },
      signal: context.signal,
    });
  } catch (error) {
    if (isAbortLikeError(error) || isAbortSignalError(context.signal, error)) {
      throw new ProviderRequestError(504, `${input.source} transit download timed out`);
    }
    throw new ProviderRequestError(
      502,
      error instanceof Error
        ? `${input.source} transit download failed: ${error.message}`
        : `${input.source} transit download failed`,
    );
  }
  // An abort that lands after the response headers arrive rejects the body read
  // outside the fetch catch above, so map it here too.
  const readTransitBody = async <T>(read: () => Promise<T>): Promise<T> => {
    try {
      return await read();
    } catch (error) {
      if (isAbortLikeError(error) || isAbortSignalError(context.signal, error)) {
        throw new ProviderRequestError(504, `${input.source} transit download timed out`);
      }
      throw error;
    }
  };

  if (!response.ok) {
    const text = await readTransitBody(() =>
      readProviderErrorTextBody(response, `${input.source} error response`, context.signal),
    );
    throw new ProviderRequestError(
      response.status >= 500 ? 502 : response.status,
      text || `${input.source} transit download failed with HTTP ${response.status}`,
    );
  }

  const mimeType = response.headers.get("content-type") ?? "application/octet-stream";
  const upload = await readTransitBody(() =>
    storeResponseInTransit(response, transitFiles, {
      name: input.name,
      mimeType,
      fieldName: input.name,
      createError: (message) => new ProviderRequestError(413, message),
      signal: context.signal,
    }),
  );
  return {
    fileId: upload.fileId,
    downloadUrl: upload.downloadUrl,
    sizeBytes: upload.sizeBytes,
    name: input.name,
    mimeType: upload.mimeType,
  };
}

function transitFileReference(input: unknown, context: TransitFileContext) {
  if (!context.transitFiles) {
    throw new ProviderRequestError(400, "Transit file storage is not enabled.");
  }

  const reference = optionalRecord(input);
  if (!reference) {
    throw new ProviderRequestError(400, "file must be a transit file reference.");
  }

  const fileId = requiredString(reference.fileId, "file.fileId", (message) => new ProviderRequestError(400, message));
  return { store: context.transitFiles, fileId, reference };
}

/** Read a user-uploaded transit file reference from action input. */
export async function readTransitFileInput(input: unknown, context: TransitFileContext): Promise<ProviderInputFile> {
  const { store, fileId, reference } = transitFileReference(input, context);
  const stored = await store.read(fileId);
  const name = optionalString(reference.name) ?? stored.name;
  const mimeType = optionalString(reference.mimeType) ?? stored.mimeType;
  const file =
    name === stored.file.name && mimeType === stored.file.type
      ? stored.file
      : new File([stored.file], name, { type: mimeType });

  return {
    fileId,
    file,
    name,
    mimeType,
    sizeBytes: stored.sizeBytes,
  };
}

export interface TransitUploadSource {
  name: string;
  sizeBytes: number;
  body: File | ReadableStream<Uint8Array>;
  openBody(): Promise<ReadableStream<Uint8Array>>;
}

/** Use scoped transit responses for large uploads; stores without streaming reads still supply a File. */
export async function withTransitUploadSource<T>(
  input: unknown,
  context: TransitFileContext,
  upload: (source: TransitUploadSource) => Promise<T>,
): Promise<T> {
  const { store, fileId, reference } = transitFileReference(input, context);
  const response = store.response?.bind(store);
  if (!response) {
    const { file } = await readTransitFileInput(input, context);
    return upload({ name: file.name, sizeBytes: file.size, body: file, openBody: async () => file.stream() });
  }

  const streams: ReadableStream<Uint8Array>[] = [];
  const open = async () => {
    const { body, headers, ok, fileName } = await response(fileId);
    const sizeBytes = parseContentLength(headers.get("content-length"));
    if (!ok || !body || sizeBytes === undefined) {
      await body?.cancel().catch(() => undefined);
      throw providerResponseError("Invalid transit file response.");
    }
    streams.push(body);
    return { body, headers, sizeBytes, fileName };
  };
  try {
    const { body, headers, sizeBytes, fileName } = await open();
    const name = optionalString(reference.name) ?? fileName ?? transitResponseFileName(headers) ?? fileId;
    return await upload({
      name,
      sizeBytes,
      body,
      async openBody() {
        const next = await open();
        if (next.sizeBytes !== sizeBytes) throw providerResponseError("Transit file size changed during upload.");
        return next.body;
      },
    });
  } finally {
    for (const stream of streams) {
      if (!stream.locked) await stream.cancel().catch(() => undefined);
    }
  }
}

/** workerd's pipeTo can wait for a pending read after abort. Cancel the reader directly. */
export async function* transitUploadChunks(
  source: TransitUploadSource,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const stream = source.body instanceof File ? source.body.stream() : source.body;
  const reader = stream.getReader();
  const abort = () => void reader.cancel(signal?.reason).catch(() => undefined);
  signal?.addEventListener("abort", abort, { once: true });
  let remaining = source.sizeBytes;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      remaining -= value.byteLength;
      if (remaining < 0) throw providerResponseError("Transit file exceeds its recorded size.");
      if (value.byteLength) yield value;
    }
    if (remaining !== 0) throw providerResponseError("Transit file ended before its recorded size.");
  } finally {
    signal?.removeEventListener("abort", abort);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

interface TransitUploadBody {
  sizeBytes: number;
  initialBody?: ReadableStream<Uint8Array>;
  openBody(): Promise<ReadableStream<Uint8Array>>;
}

/** Frame only HTTP request bodies, not streams read locally for hashing or chunking. */
export async function fetchTransitUpload(
  fetcher: typeof fetch,
  url: string,
  init: Omit<RequestInit, "body" | "redirect">,
  source: TransitUploadBody,
): Promise<Response> {
  let initial = source.initialBody;
  const streams: ReadableStream<Uint8Array>[] = [];
  const open = async () => {
    const body = initial ?? (await source.openBody());
    initial = undefined;
    const stream = fixedLengthUploadBody(body, source.sizeBytes);
    streams.push(stream);
    return stream;
  };
  try {
    return await fetchUploadWithRedirects(fetcher, url, init, open, source.sizeBytes);
  } finally {
    for (const stream of streams) {
      if (!stream.locked) await stream.cancel().catch(() => undefined);
    }
  }
}

/** Read the two filename forms emitted by transitFileResponse, preferring the original UTF-8 name. */
function transitResponseFileName(headers: Headers): string | undefined {
  const value = headers.get("content-disposition") ?? "";
  const encoded = /;\s*filename\*=UTF-8''([^;]+)$/i.exec(value)?.[1];
  if (encoded) return decodeURIComponent(encoded);
  return /;\s*filename="([^"]*)"/i.exec(value)?.[1];
}

interface StagedUploadSourceInput {
  url: string;
  fieldName: string;
  maximumBytes: number;
  timeoutMs?: number;
  allowEmpty?: boolean;
}

interface StagedUploadSource {
  contentType?: string;
  body: ReadableStream<Uint8Array>;
  openBody: () => Promise<ReadableStream<Uint8Array>>;
  size: number;
}

/** Stage an unknown-length upload in scoped transit storage and remove it after use. */
export async function withStagedUploadSource<T>(
  input: StagedUploadSourceInput,
  context: FileTransferContext,
  upload: (file: StagedUploadSource) => Promise<T>,
): Promise<T> {
  const store = context.transitFiles;
  if (!store) throw providerInputError("This upload requires transit file storage.");
  // Only wrap with a local timeout when explicitly requested so callers that already
  // run inside runProviderRequest keep receiving their exact signal and abort reason.
  const timeout = input.timeoutMs !== undefined ? createProviderTimeout(context.signal, input.timeoutMs) : undefined;
  const downloadSignal = timeout ? timeout.signal : context.signal;
  let staged: TransitFileUpload;
  let contentType: string | undefined;
  try {
    const response = await createProviderFetch({ fetch: context.fetcher })(input.url, { signal: downloadSignal });
    if (!response.ok || (!response.body && !input.allowEmpty)) {
      await response.body?.cancel();
      throw providerInputError(`${input.fieldName} download failed with HTTP ${response.status}`);
    }
    staged = await storeResponseInTransit(response, store, {
      maxBytes: input.maximumBytes,
      name: "provider-upload",
      mimeType: "application/octet-stream",
      fieldName: input.fieldName,
      createError: providerInputError,
      signal: downloadSignal,
    });
    contentType = response.headers.get("content-type") ?? undefined;
  } catch (error) {
    if (timeout?.didTimeout()) {
      throw new ProviderRequestError(504, `${input.fieldName} request timed out`);
    }
    throw error;
  } finally {
    timeout?.cleanup();
  }

  const openedBodies: ReadableStream<Uint8Array>[] = [];
  const openBody = async (): Promise<ReadableStream<Uint8Array>> => {
    const stream = store.response
      ? (await store.response(staged.fileId)).body
      : (await store.read(staged.fileId)).file.stream();
    if (!stream) throw providerResponseError("Staged upload is missing its body.");
    openedBodies.push(stream);
    return stream;
  };
  try {
    if (!input.allowEmpty && !staged.sizeBytes) {
      throw providerInputError(`${input.fieldName} returned an empty file`);
    }
    const body = await openBody();
    return await upload({
      body,
      openBody,
      size: staged.sizeBytes,
      contentType,
    });
  } finally {
    for (const stream of openedBodies) {
      if (!stream.locked) await stream.cancel().catch(() => undefined);
    }
    await store.delete(staged.fileId).catch(() => undefined);
  }
}

interface PreparedUploadSource {
  contentType?: string;
  body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>;
  openBody: () => Promise<ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>>;
  size: number;
}

interface UploadSourceWithFallbackInput {
  url: string;
  fieldName: string;
  maximumBytes?: number;
  timeoutMs?: number;
  allowEmpty?: boolean;
}

/**
 * Send a measured byte or stream upload while following replayable redirects
 * through {@link fetchWithReplayableBody}, preserving `requestId`,
 * `redirectHop`, DNS checks, and cross-origin header stripping across hops.
 */
export async function fetchUploadWithRedirects(
  fetcher: typeof fetch,
  url: string,
  init: Omit<RequestInit, "body" | "redirect">,
  openBody: () => Promise<ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>>,
  sizeBytes: number,
  initialBody?: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has("content-length")) {
    headers.set("content-length", String(sizeBytes));
  }
  return fetchWithReplayableBody(fetcher, url, { ...init, headers }, { openBody, initialBody });
}

/**
 * Build a fetch `RequestInit` for a measured byte or stream upload body.
 * Sets `content-length` when absent and enables `duplex: "half"` for streams.
 */
export function createUploadRequestInit(
  init: Omit<RequestInit, "body">,
  body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
  sizeBytes: number,
): RequestInit & { duplex?: "half" } {
  const headers = new Headers(init.headers);
  if (!headers.has("content-length")) {
    headers.set("content-length", String(sizeBytes));
  }
  const requestInit: RequestInit & { duplex?: "half" } = {
    ...init,
    headers,
    body,
  };
  if (body instanceof ReadableStream) {
    requestInit.duplex = "half";
  }
  return requestInit;
}

interface StreamingMultipartFilePart {
  name: string;
  fileName: string;
  contentType: string;
  body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>;
  openBody: () => Promise<ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>>;
  size: number;
}

interface StreamingMultipartField {
  name: string;
  value: string;
}

export interface StreamingMultipartBody {
  contentType: string;
  contentLength: number;
  openBody: () => Promise<ReadableStream<Uint8Array>>;
}

function escapeMultipartParam(value: string): string {
  return value.replaceAll("\r", "%0D").replaceAll("\n", "%0A").replaceAll('"', "%22");
}

function sanitizePartContentType(value: string): string {
  const cleaned = value.split(/[\r\n]/, 1)[0]?.trim() ?? "";
  return cleaned || "application/octet-stream";
}

/**
 * Build an exact-length streaming `multipart/form-data` body so uploads avoid
 * buffering files into `Uint8Array`/`FormData`. The first `openBody()` reuses
 * `filePart.body`; subsequent calls invoke `filePart.openBody()` for redirects.
 */
export function createStreamingMultipartBody(
  filePart: StreamingMultipartFilePart,
  fields: readonly StreamingMultipartField[] = [],
): StreamingMultipartBody {
  const encoder = new TextEncoder();
  const boundary = `----oomol-multipart-${crypto.randomUUID().replaceAll("-", "")}`;
  const encodedFields = fields.map((field) =>
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${escapeMultipartParam(field.name)}"\r\n\r\n${field.value}\r\n`,
    ),
  );
  const filePreamble = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${escapeMultipartParam(filePart.name)}"; filename="${escapeMultipartParam(filePart.fileName)}"\r\nContent-Type: ${sanitizePartContentType(filePart.contentType)}\r\n\r\n`,
  );
  const trailer = encoder.encode(`\r\n--${boundary}--\r\n`);
  const contentLength =
    encodedFields.reduce((sum, chunk) => sum + chunk.byteLength, 0) +
    filePreamble.byteLength +
    filePart.size +
    trailer.byteLength;

  let firstOpen = true;
  const openBody = async (): Promise<ReadableStream<Uint8Array>> => {
    const fileBody = firstOpen ? filePart.body : await filePart.openBody();
    firstOpen = false;
    let fileReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let cancelled = false;
    let index = 0;

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (cancelled) {
          return;
        }
        if (index < encodedFields.length) {
          controller.enqueue(encodedFields[index++]!);
          return;
        }
        if (index === encodedFields.length) {
          index += 1;
          controller.enqueue(filePreamble);
          return;
        }
        if (index === encodedFields.length + 1) {
          if (fileBody instanceof Uint8Array) {
            index += 1;
            if (fileBody.byteLength > 0) {
              controller.enqueue(fileBody);
              return;
            }
          } else {
            const reader = fileReader ?? fileBody.getReader();
            fileReader = reader;
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (cancelled) {
                  reader.releaseLock();
                  if (fileReader === reader) fileReader = undefined;
                  return;
                }
                if (done) {
                  reader.releaseLock();
                  if (fileReader === reader) fileReader = undefined;
                  index += 1;
                  controller.enqueue(trailer);
                  controller.close();
                  return;
                }
                if (value.byteLength > 0) {
                  controller.enqueue(value);
                  return;
                }
              }
            } catch (error) {
              reader.releaseLock();
              if (fileReader === reader) fileReader = undefined;
              throw error;
            }
          }
        }
        controller.enqueue(trailer);
        controller.close();
      },
      async cancel(reason) {
        cancelled = true;
        if (fileReader) {
          const reader = fileReader;
          await reader.cancel(reason).catch(() => undefined);
          reader.releaseLock();
          if (fileReader === reader) fileReader = undefined;
        } else if (fileBody instanceof ReadableStream && !fileBody.locked) {
          await fileBody.cancel(reason).catch(() => undefined);
        }
      },
    });

    return fixedLengthUploadBody(stream, contentLength);
  };

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    contentLength,
    openBody,
  };
}

/** Workers ignores manual Content-Length on ordinary streams; use fixed-length framing when available. */
function fixedLengthUploadBody(stream: ReadableStream<Uint8Array>, contentLength: number): ReadableStream<Uint8Array> {
  const FixedLengthStreamCtor = (
    globalThis as { FixedLengthStream?: new (expectedLength: number) => TransformStream<Uint8Array, Uint8Array> }
  ).FixedLengthStream;
  if (!FixedLengthStreamCtor) return stream;
  const fixed = new FixedLengthStreamCtor(contentLength);
  void stream.pipeTo(fixed.writable).catch(() => undefined);
  return fixed.readable;
}

/**
 * Stream an upload source through scoped transit storage only when the backend
 * supports `createFromStream`, falling back to bounded in-memory buffering otherwise.
 */
export async function withUploadSource<T>(
  input: UploadSourceWithFallbackInput,
  context: FileTransferContext,
  upload: (source: PreparedUploadSource) => Promise<T>,
): Promise<T> {
  const store = context.transitFiles;
  if (store?.createFromStream) {
    return withStagedUploadSource(
      {
        url: input.url,
        fieldName: input.fieldName,
        maximumBytes: input.maximumBytes ?? Math.min(store.maxBytes, defaultUploadSourceMaxBytes),
        timeoutMs: input.timeoutMs ?? 15_000,
        allowEmpty: input.allowEmpty,
      },
      context,
      upload,
    );
  }
  const source = await downloadUploadSource({
    url: input.url,
    fieldName: input.fieldName,
    fetcher: context.fetcher,
    maximumBytes: input.maximumBytes ?? defaultUploadSourceMaxBytes,
    timeoutMs: input.timeoutMs,
    signal: context.signal,
  });
  if (!input.allowEmpty && source.bytes.byteLength === 0) {
    throw providerInputError(`${input.fieldName} returned an empty file`);
  }
  const bytes = source.bytes as Uint8Array<ArrayBuffer>;
  return upload({
    body: bytes,
    openBody: async () => bytes,
    size: bytes.byteLength,
    contentType: source.contentType,
  });
}
