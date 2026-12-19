import type { TransitFileWriter } from "../core/types.ts";
import type { ProviderRequestContext } from "./provider-runtime.ts";

import { optionalRecord, optionalString, requiredString } from "../core/cast.ts";
import { readBoundedResponseBytes, storeResponseInTransit } from "../core/request.ts";
import {
  ProviderRequestError,
  createProviderFetch,
  defaultProviderJsonMaxResponseBytes,
  isAbortLikeError,
  isAbortSignalError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  runProviderRequest,
} from "./provider-runtime.ts";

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
        maxBytes: input.maximumBytes ?? defaultProviderJsonMaxResponseBytes,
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
}

interface StagedUploadSource {
  contentType?: string;
  body: ReadableStream<Uint8Array>;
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
  const response = await createProviderFetch({ fetch: context.fetcher })(input.url, { signal: context.signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw providerInputError(`${input.fieldName} download failed with HTTP ${response.status}`);
  }

  const staged = await storeResponseInTransit(response, store, {
    maxBytes: input.maximumBytes,
    name: "provider-upload",
    mimeType: "application/octet-stream",
    fieldName: input.fieldName,
    createError: providerInputError,
    signal: context.signal,
  });

  let body: ReadableStream<Uint8Array> | null = null;
  try {
    if (!staged.sizeBytes) throw providerInputError(`${input.fieldName} returned an empty file`);
    body = store.response
      ? (await store.response(staged.fileId)).body
      : (await store.read(staged.fileId)).file.stream();
    if (!body) throw providerResponseError("Staged upload is missing its body.");
    return await upload({
      body,
      size: staged.sizeBytes,
      contentType: response.headers.get("content-type") ?? undefined,
    });
  } finally {
    if (body && !body.locked) await body.cancel().catch(() => undefined);
    await store.delete(staged.fileId).catch(() => undefined);
  }
}

export interface PreparedUploadSource {
  contentType?: string;
  body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>;
  size: number;
}

interface UploadSourceWithFallbackInput {
  url: string;
  fieldName: string;
  maximumBytes?: number;
  timeoutMs?: number;
}

/**
 * Stream an upload source through scoped transit storage when available,
 * falling back to bounded in-memory buffering otherwise.
 */
export async function withUploadSource<T>(
  input: UploadSourceWithFallbackInput,
  context: FileTransferContext,
  upload: (source: PreparedUploadSource) => Promise<T>,
): Promise<T> {
  if (context.transitFiles) {
    return withStagedUploadSource(
      {
        url: input.url,
        fieldName: input.fieldName,
        maximumBytes: input.maximumBytes ?? context.transitFiles.maxBytes,
      },
      context,
      upload,
    );
  }
  const source = await downloadUploadSource({
    url: input.url,
    fieldName: input.fieldName,
    fetcher: context.fetcher,
    maximumBytes: input.maximumBytes ?? defaultProviderJsonMaxResponseBytes,
    timeoutMs: input.timeoutMs,
    signal: context.signal,
  });
  return upload({
    body: source.bytes as Uint8Array<ArrayBuffer>,
    size: source.bytes.byteLength,
    contentType: source.contentType,
  });
}
