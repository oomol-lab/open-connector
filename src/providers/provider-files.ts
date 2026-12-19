import type { TransitFileWriter } from "../core/types.ts";
import type { ProviderRequestContext } from "./provider-runtime.ts";

import { optionalRecord, optionalString, requiredString } from "../core/cast.ts";
import { crossOriginSafeHeaders } from "../core/guarded-fetch.ts";
import { readBoundedResponseBytes, storeResponseInTransit } from "../core/request.ts";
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

interface FileTransferContext extends ProviderRequestContext {
  transitFiles?: TransitFileWriter;
}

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

/**
 * Read a user-uploaded transit file reference from action input.
 */
export async function readTransitFileInput(
  input: unknown,
  context: Pick<FileTransferContext, "transitFiles">,
): Promise<ProviderInputFile> {
  if (!context.transitFiles) {
    throw new ProviderRequestError(400, "Transit file storage is not enabled.");
  }

  const reference = optionalRecord(input);
  if (!reference) {
    throw new ProviderRequestError(400, "file must be a transit file reference.");
  }

  const fileId = requiredString(reference.fileId, "file.fileId", (message) => new ProviderRequestError(400, message));
  const stored = await context.transitFiles.read(fileId);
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
  let staged: Awaited<ReturnType<typeof storeResponseInTransit>>;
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

const maxUploadRedirects = 5;

/**
 * Send a measured byte or stream upload while following replayable redirects
 * (307/308, plus 301/302 for non-POST methods such as PUT) by reopening the
 * body stream for each hop. Every hop still goes through the supplied guarded
 * fetcher with `redirect: "manual"` and strips non-safe headers on cross-origin
 * redirects.
 */
export async function fetchUploadWithRedirects(
  fetcher: typeof fetch,
  url: string,
  init: Omit<RequestInit, "body" | "redirect"> & { headers?: HeadersInit },
  openBody: () => Promise<ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>>,
  sizeBytes: number,
  initialBody?: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>,
): Promise<Response> {
  let currentUrl = new URL(url);
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  for (let redirects = 0; ; redirects++) {
    const body = redirects === 0 && initialBody !== undefined ? initialBody : await openBody();
    const response = await fetcher(
      currentUrl.toString(),
      createUploadRequestInit({ ...init, headers: new Headers(headers), redirect: "manual" }, body, sizeBytes),
    );
    const replaysBody =
      response.status === 307 ||
      response.status === 308 ||
      ((response.status === 301 || response.status === 302) && method !== "POST");
    if (!replaysBody || !response.headers.get("location")) {
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    if (redirects >= maxUploadRedirects) {
      throw providerResponseError("request was redirected too many times");
    }
    const nextUrl = new URL(response.headers.get("location")!, currentUrl);
    if (nextUrl.origin !== currentUrl.origin) {
      for (const name of [...headers.keys()]) {
        if (!crossOriginSafeHeaders.has(name)) {
          headers.delete(name);
        }
      }
    }
    currentUrl = nextUrl;
  }
}

/**
 * Build a fetch `RequestInit` for a measured byte or stream upload body.
 * Sets `content-length` when absent and enables `duplex: "half"` for streams.
 */
export function createUploadRequestInit(
  init: Omit<RequestInit, "body"> & { headers?: HeadersInit },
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
