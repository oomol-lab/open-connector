import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { looseArray, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { assertPublicHttpUrl, storeResponseInTransit } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerFetch,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputNumber,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "snapshotarchive";
const providerName = "SnapshotArchive";
const apiBaseUrl = "https://api.snapshotarchive.com/v1";
/** The PDF is generated while the request waits. */
const downloadTimeoutMs = 90_000;

const fileExtensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "application/pdf": "pdf",
};

interface SnapshotArchiveRequest {
  path: string;
  method?: "GET" | "POST";
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

type SnapshotArchiveActionHandler = (
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
) => Promise<unknown>;

/** Send one request to the API. Redirects are not followed, so the key never leaves the API host. */
function sendSnapshotArchive(
  context: ApiKeyProviderContext,
  input: SnapshotArchiveRequest,
  signal: AbortSignal,
): Promise<Response> {
  const url = new URL(`${apiBaseUrl}/${input.path}`);
  setSearchParams(
    url,
    Object.fromEntries(
      Object.entries(input.query ?? {}).map(([key, value]) => [key, value === undefined ? undefined : String(value)]),
    ),
  );
  const headers = new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${context.apiKey}`,
    "user-agent": providerUserAgent,
  });
  if (input.body) headers.set("content-type", "application/json");
  return context.fetcher(url, {
    method: input.method ?? "GET",
    headers,
    body: input.body ? JSON.stringify(input.body) : undefined,
    redirect: "manual",
    signal,
  });
}

function requestSnapshotArchive(
  context: ApiKeyProviderContext,
  input: SnapshotArchiveRequest,
): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: providerName }, async (signal) => {
    const response = await sendSnapshotArchive(context, input, signal);
    if (!response.ok) {
      throw await readSnapshotArchiveError(response, input.phase ?? "execute", signal);
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: `${providerName} returned invalid JSON`,
    });
    return requiredResponseRecord(payload, `${providerName} response`);
  });
}

/** Errors are `{ error: { code, message } }`, `{ message }`, or `{ message, errors }` with messages per field. */
async function readSnapshotArchiveError(
  response: Response,
  phase: ProviderRequestPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const body = optionalRecord(payload);
  const fields = Object.values(optionalRecord(body?.errors) ?? {})
    .flatMap((messages) => looseArray(messages).map(optionalString))
    .filter(Boolean);
  const message =
    fields.length > 0
      ? fields.join(" ")
      : (optionalString(optionalRecord(body?.error)?.message) ??
        optionalString(body?.message) ??
        `${providerName} request failed with HTTP ${response.status}`);
  // A key that is refused while it is being connected is a form error, not a reason to reconnect.
  const refusedKey = response.status === 401 || response.status === 403;
  const status = phase === "validate" && refusedKey ? 400 : response.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

/** Single items are wrapped in `data`; lists keep `data` next to their paging in `meta`. */
async function requestItem(
  context: ApiKeyProviderContext,
  input: SnapshotArchiveRequest,
): Promise<Record<string, unknown>> {
  const payload = await requestSnapshotArchive(context, input);
  return requiredResponseRecord(payload.data, `${providerName} response data`);
}

/**
 * Send a write. SnapshotArchive has no idempotency key, so after a timeout or a server error the caller is told that it
 * may have gone through, and where to look before trying again.
 */
async function sendWrite(
  context: ApiKeyProviderContext,
  input: SnapshotArchiveRequest,
  listAction: string,
): Promise<Record<string, unknown>> {
  try {
    return await requestItem(context, { ...input, method: "POST" });
  } catch (error) {
    if (!(error instanceof ProviderRequestError) || error.status < 500) {
      throw error;
    }
    throw new ProviderRequestError(
      error.status,
      `${error.message} (${providerName} may still have done it; look in ${listAction} before trying again)`,
      error.details,
      error.code,
    );
  }
}

function monitorPath(value: unknown, suffix = ""): string {
  return `monitors/${encodeNonDotPathSegment(String(requiredInputNumber(value, "monitor_id")))}${suffix}`;
}

function snapshotPath(value: unknown, suffix = ""): string {
  return `snapshots/${encodeNonDotPathSegment(requiredInputString(value, "snapshot_id"))}${suffix}`;
}

function listOfMonitor(suffix: string): SnapshotArchiveActionHandler {
  return ({ monitor_id: id, ...query }, context) =>
    requestSnapshotArchive(context, { path: monitorPath(id, suffix), query });
}

/**
 * Open a file of a snapshot. The API sends the PDF itself and redirects to a signed storage address for the
 * screenshot, which is fetched without the API key.
 */
async function openSnapshotFile(context: ApiKeyProviderContext, path: string, signal: AbortSignal): Promise<Response> {
  const response = await sendSnapshotArchive(context, { path }, signal);
  const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
  if (!location) {
    if (!response.ok) throw await readSnapshotArchiveError(response, "execute", signal);
    return response;
  }
  void response.body?.cancel().catch(() => undefined);
  const target = assertPublicHttpUrl(new URL(location, `${apiBaseUrl}/`).toString(), {
    fieldName: "snapshot file location",
    createError: providerResponseError,
  });
  const stored = await providerFetch(target, { headers: { "user-agent": providerUserAgent }, signal });
  if (!stored.ok) {
    void stored.body?.cancel().catch(() => undefined);
    throw providerResponseError(`${providerName} file download failed with HTTP ${stored.status}`);
  }
  return stored;
}

const snapshotArchiveActionHandlers: ProviderActionHandlers<typeof service, SnapshotArchiveActionHandler> = {
  list_monitors(input, context) {
    return requestSnapshotArchive(context, { path: "monitors", query: input });
  },
  get_monitor(input, context) {
    return requestItem(context, { path: monitorPath(input.monitor_id) });
  },
  create_monitor(input, context) {
    return sendWrite(context, { path: "monitors", body: input }, "list_monitors");
  },
  trigger_snapshot(input, context) {
    return sendWrite(context, { path: monitorPath(input.monitor_id, "/trigger") }, "list_snapshots");
  },
  list_snapshots: listOfMonitor("/snapshots"),
  get_snapshot(input, context) {
    return requestItem(context, { path: snapshotPath(input.snapshot_id) });
  },
  download_snapshot(input, context) {
    const transitFiles = context.transitFiles;
    if (!transitFiles) {
      throw new ProviderRequestError(503, `Downloading from ${providerName} requires transit file storage.`);
    }
    const format = optionalString(input.format) ?? "screenshot";
    const path = snapshotPath(input.snapshot_id, format === "pdf" ? "/pdf" : "/screenshot");
    return runProviderRequest(
      { signal: context.signal, label: `${providerName} download`, timeoutMs: downloadTimeoutMs },
      async (signal) => {
        const response = await openSnapshotFile(context, path, signal);
        const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
        const extension = fileExtensions[mimeType];
        if (!extension) {
          void response.body?.cancel().catch(() => undefined);
          throw providerResponseError(`${providerName} returned ${mimeType || "no content type"} instead of a file`);
        }
        const name = `snapshot-${requiredInputString(input.snapshot_id, "snapshot_id")}.${extension}`;
        const upload = await storeResponseInTransit(response, transitFiles, {
          name,
          mimeType,
          fieldName: `${providerName} file`,
          createError: (message) => new ProviderRequestError(413, message),
          signal,
        });
        if (upload.sizeBytes === 0) {
          await transitFiles.delete(upload.fileId).catch(() => undefined);
          throw providerResponseError(`${providerName} returned an empty file`);
        }
        return {
          file: {
            fileId: upload.fileId,
            name,
            mimeType,
            sizeBytes: upload.sizeBytes,
            downloadUrl: upload.downloadUrl,
          },
        };
      },
    );
  },
  list_diffs: listOfMonitor("/diffs"),
  get_usage(_input, context) {
    return requestItem(context, { path: "account/usage" });
  },
};

// No generic proxy: the same key can delete archived captures for good, publish them and mail them to anyone.
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, snapshotArchiveActionHandlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await requestItem(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "account", phase: "validate" },
    );
    const accountId = optionalInteger(account.id);
    return {
      profile: {
        accountId: accountId === undefined ? undefined : `${service}:${accountId}`,
        displayName: optionalString(account.name) ?? providerName,
      },
      metadata: { validationEndpoint: "/v1/account" },
    };
  },
};
