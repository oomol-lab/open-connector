import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { StreamingMultipartBody } from "../provider-files.ts";

import { sha256Hex } from "../../core/aws-sigv4.ts";
import {
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  requiredStringArray,
} from "../../core/cast.ts";
import { assertPublicHttpUrl, storeResponseInTransit } from "../../core/request.ts";
import { createJsonRequestError } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  createStreamingMultipartBody,
  createUploadRequestInit,
  readTransitFileInput,
  withUploadSource,
} from "../provider-files.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  createProviderRetryDetails,
  encodeNonDotPathSegment,
  providerFetch,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  readRetryAfterSeconds,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
} from "../provider-runtime.ts";

const service = "billionverify";
const providerName = "BillionVerify API";
const apiBaseUrl = "https://api.billionverify.com";
const apiKeyHeader = "BV-API-KEY";
// Long polling holds a status request open for up to 90 seconds before the API answers.
const longPollGraceMs = 15_000;
// File uploads and result downloads move whole files, which can exceed the shared default.
const fileTransferTimeoutMs = 300_000;

type BillionVerifyHandler = ProviderRuntimeHandler<ApiKeyProviderContext>;

interface BillionVerifyRequest {
  path: string;
  method?: "GET" | "POST";
  query?: Record<string, string | undefined>;
  json?: Record<string, unknown>;
  form?: FormData;
  multipart?: StreamingMultipartBody;
  phase?: ProviderRequestPhase;
  timeoutMs?: number;
}

function buildApiUrl(path: string, query: Record<string, string | undefined> = {}): URL {
  const url = new URL(path, apiBaseUrl);
  setSearchParams(url, query);
  return url;
}

function apiHeaders(apiKey: string, json: boolean): Headers {
  const headers = new Headers({ "accept": "application/json", "user-agent": providerUserAgent });
  headers.set(apiKeyHeader, apiKey);
  if (json) headers.set("content-type", "application/json");
  return headers;
}

/**
 * Send one JSON API request and return the `data` field of BillionVerify's
 * `{ success, code, message, data }` envelope.
 */
function requestBillionVerify(
  context: ApiKeyProviderContext,
  request: BillionVerifyRequest,
): Promise<Record<string, unknown>> {
  return runProviderRequest(
    { label: providerName, signal: context.signal, timeoutMs: request.timeoutMs },
    async (signal) => {
      const headers = apiHeaders(context.apiKey, request.json !== undefined);
      let init: RequestInit;
      if (request.multipart) {
        headers.set("content-type", request.multipart.contentType);
        init = createUploadRequestInit(
          {
            method: request.method ?? "GET",
            headers,
            // Every endpoint is on the fixed API origin; a redirect must never replay the key elsewhere.
            redirect: "manual",
            signal,
          },
          await request.multipart.openBody(),
          request.multipart.contentLength,
        );
      } else {
        init = {
          method: request.method ?? "GET",
          headers,
          body: request.json !== undefined ? JSON.stringify(request.json) : request.form,
          // Every endpoint is on the fixed API origin; a redirect must never replay the key elsewhere.
          redirect: "manual",
          signal,
        };
      }
      const response = await context.fetcher(buildApiUrl(request.path, request.query), init);
      if (!response.ok) throw await readBillionVerifyError(response, request.phase ?? "execute", signal);
      const payload = requiredResponseRecord(
        await readProviderJsonBody(response, {
          emptyBody: {},
          invalidJsonMessage: `${providerName} returned invalid JSON`,
        }),
        `${providerName} response`,
      );
      if (payload.success === false) {
        throw providerResponseError(optionalString(payload.message) ?? `${providerName} reported a failed request`);
      }
      const data = requiredResponseRecord(payload.data, `${providerName} response data`);
      if (Object.keys(data).length === 0) throw providerResponseError(`${providerName} returned empty data`);
      return data;
    },
  );
}

/**
 * BillionVerify reports failures in the same envelope, with the detail in
 * `error.message`. HTTP 402 means the account is out of credits; HTTP 429
 * carries the reset time as a Unix timestamp in `X-RateLimit-Reset`.
 */
async function readBillionVerifyError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const record = optionalRecord(payload);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message =
    optionalString(optionalRecord(record?.error)?.message) ?? optionalString(record?.message) ?? fallback.message;
  const details = response.status === 429 ? createProviderRetryDetails(payload, readRateLimitDelay(response)) : payload;
  return new ProviderRequestError(fallback.status, message, details, fallback.code);
}

function readRateLimitDelay(response: Response): number | undefined {
  const retryAfter = readRetryAfterSeconds(response.headers);
  if (retryAfter !== undefined) return retryAfter;
  const reset = optionalInteger(Number(response.headers.get("x-ratelimit-reset")));
  // Round the remaining time up so a client that obeys the hint never retries before the reset.
  return reset ? Math.max(0, Math.ceil((reset * 1000 - Date.now()) / 1000)) : undefined;
}

async function getCreditBalance(
  context: ApiKeyProviderContext,
  phase: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const balance = await requestBillionVerify(context, { path: "/v1/credits", phase });
  if (optionalInteger(balance.credits_balance) === undefined) {
    throw providerResponseError(`${providerName} returned an invalid credit balance`);
  }
  return balance;
}

/** Fields shared by the single and bulk verification endpoints. */
function verificationOptions(input: Record<string, unknown>): Record<string, unknown> {
  return {
    check_smtp: optionalBoolean(input.check_smtp),
    force_refresh: optionalBoolean(input.force_refresh),
    include_domain_reputation: optionalBoolean(input.include_domain_reputation),
  };
}

function fileNameFromUrl(url: URL): string {
  return url.pathname.split("/").pop() || "emails.csv";
}

/** Read the file to verify from a transit file reference or a public URL. */
const handlers: ProviderActionHandlers<typeof service, BillionVerifyHandler> = {
  verify_email(input, context) {
    return requestBillionVerify(context, {
      method: "POST",
      path: "/v1/verify/single",
      json: { email: requiredInputString(input.email, "email"), ...verificationOptions(input) },
    });
  },
  verify_emails(input, context) {
    return requestBillionVerify(context, {
      method: "POST",
      path: "/v1/verify/bulk",
      json: { emails: requiredStringArray(input.emails, "emails", providerInputError), ...verificationOptions(input) },
    });
  },
  async verify_email_file(input, context) {
    const reference = optionalRecord(input.file);
    const fileUrl = optionalString(input.file_url);
    if (Boolean(reference) === Boolean(fileUrl)) throw providerInputError("Provide exactly one of file or file_url.");
    const fields: Array<{ name: string; value: string }> = [];
    const emailColumn = optionalString(input.email_column);
    if (emailColumn) fields.push({ name: "email_column", value: emailColumn });
    const preserveOriginal = optionalBoolean(input.preserve_original);
    if (preserveOriginal !== undefined) fields.push({ name: "preserve_original", value: String(preserveOriginal) });
    const checkSmtp = optionalBoolean(input.check_smtp);
    if (checkSmtp !== undefined) fields.push({ name: "check_smtp", value: String(checkSmtp) });
    if (reference) {
      const file = await readTransitFileInput(reference, context);
      const form = new FormData();
      form.append("file", new File([file.file], file.name, { type: file.mimeType }));
      for (const field of fields) form.append(field.name, field.value);
      return requestBillionVerify(context, {
        method: "POST",
        path: "/v1/verify/file",
        form,
        timeoutMs: fileTransferTimeoutMs,
      });
    }
    const url = assertPublicHttpUrl(fileUrl!, { fieldName: "file_url", createError: providerInputError });
    // A caller-supplied URL is fetched with public-only egress, never the API's own fetcher.
    return withUploadSource(
      { url: url.toString(), fieldName: "file_url" },
      { ...context, fetcher: providerFetch },
      (source) =>
        requestBillionVerify(context, {
          method: "POST",
          path: "/v1/verify/file",
          multipart: createStreamingMultipartBody(
            {
              name: "file",
              fileName: optionalString(input.file_name) ?? fileNameFromUrl(url),
              contentType: source.contentType ?? "application/octet-stream",
              body: source.body,
              openBody: source.openBody,
              size: source.size,
            },
            fields,
          ),
          timeoutMs: fileTransferTimeoutMs,
        }),
    );
  },
  get_file_verification(input, context) {
    const waitSeconds = optionalInteger(input.wait_seconds);
    return requestBillionVerify(context, {
      path: `/v1/verify/file/${encodeNonDotPathSegment(requiredInputString(input.job_id, "job_id"))}`,
      query: { timeout: waitSeconds ? String(waitSeconds) : undefined },
      timeoutMs: waitSeconds ? waitSeconds * 1000 + longPollGraceMs : undefined,
    });
  },
  async download_file_results(input, context) {
    const transitFiles = context.transitFiles;
    if (!transitFiles) {
      throw new ProviderRequestError(503, "Downloading BillionVerify results requires transit file storage.");
    }
    const jobId = requiredInputString(input.job_id, "job_id");
    const statuses =
      input.statuses === undefined ? [] : requiredStringArray(input.statuses, "statuses", providerInputError);
    return runProviderRequest(
      { label: `${providerName} results download`, signal: context.signal, timeoutMs: fileTransferTimeoutMs },
      async (signal) => {
        const query = Object.fromEntries(statuses.map((status) => [status, "true"]));
        const response = await openResultsCsv(
          context,
          `/v1/verify/file/${encodeNonDotPathSegment(jobId)}/results`,
          query,
          signal,
        );
        const name = `billionverify-${jobId}-${statuses.join("-") || "all"}.csv`;
        const upload = await storeResponseInTransit(response, transitFiles, {
          name,
          mimeType: "text/csv",
          fieldName: `${providerName} results download`,
          createError: (message) => new ProviderRequestError(413, message),
          signal,
        });
        return {
          file: {
            fileId: upload.fileId,
            name,
            mimeType: "text/csv",
            sizeBytes: upload.sizeBytes,
            downloadUrl: upload.downloadUrl,
          },
        };
      },
    );
  },
  get_credit_balance(_input, context) {
    return getCreditBalance(context, "execute");
  },
};

/**
 * Open the result CSV stream. The API either answers with the CSV or redirects
 * to a pre-signed storage URL, which is fetched without the API key.
 */
async function openResultsCsv(
  context: ApiKeyProviderContext,
  path: string,
  query: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  const requestUrl = buildApiUrl(path, query);
  const response = await context.fetcher(requestUrl, {
    headers: { [apiKeyHeader]: context.apiKey, "accept": "text/csv", "user-agent": providerUserAgent },
    redirect: "manual",
    signal,
  });
  const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
  if (location) {
    void response.body?.cancel().catch(() => undefined);
    const target = assertPublicHttpUrl(new URL(location, requestUrl).toString(), {
      fieldName: "results location",
      createError: providerResponseError,
    });
    const stored = await providerFetch(target, { headers: { "user-agent": providerUserAgent }, signal });
    if (!stored.ok) {
      void stored.body?.cancel().catch(() => undefined);
      throw providerResponseError(`${providerName} results download failed with HTTP ${stored.status}`);
    }
    return stored;
  }
  if (!response.ok) throw await readBillionVerifyError(response, "execute", signal);
  return response;
}

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: apiBaseUrl,
  auth: { type: "api_key_header", name: apiKeyHeader },
  skipDnsValidation: true,
  // DNS validation is skipped for the fixed API host only, so a redirect is returned rather than followed.
  redirect: "manual",
  defaultHeaders: { accept: "application/json" },
  readError: (response) => readBillionVerifyError(response, "execute"),
});

export const credentialValidators: CredentialValidators = {
  // The credit balance needs a valid key (401 otherwise) and uses no credits.
  async apiKey(input, { fetcher, signal }) {
    const apiKey = input.apiKey;
    const balance = await getCreditBalance({ apiKey, fetcher, signal }, "validate");
    const accountId = optionalString(balance.account_id);
    const keyName = optionalString(balance.api_key_name);
    return {
      profile: {
        accountId: accountId ? `billionverify:${accountId}` : `billionverify:key:${sha256Hex(apiKey).slice(0, 16)}`,
        ...(keyName ? { displayName: keyName } : {}),
      },
      metadata: { validationEndpoint: "/v1/credits" },
    };
  },
};
