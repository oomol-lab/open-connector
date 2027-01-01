import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { looseArray, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { storeResponseInTransit } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "screenshotrun";
const providerName = "ScreenshotRun";
const apiBaseUrl = "https://api.screenshotrun.com/v1";

const defaultPageTimeoutSeconds = 30;
/** Rendering and transfer time on top of the page load, which the API limits separately. */
const captureGraceSeconds = 30;
/** The API documentation asks for at least 120 seconds on heavy pages. */
const markdownTimeoutMs = 120_000;

const fileExtensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/tiff": "tiff",
  "application/pdf": "pdf",
};

interface ScreenshotRunRequest {
  path: string;
  /** JSON body; a request with a body is sent as POST. */
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

type ScreenshotRunActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

/** Send one request and return its successful response with the body unread. */
async function openScreenshotRun(
  context: ApiKeyProviderContext,
  input: ScreenshotRunRequest,
  signal: AbortSignal,
): Promise<Response> {
  const headers = new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${context.apiKey}`,
    "user-agent": providerUserAgent,
  });
  if (input.body) headers.set("content-type", "application/json");
  const response = await context.fetcher(`${apiBaseUrl}${input.path}`, {
    method: input.body ? "POST" : "GET",
    headers,
    body: input.body ? JSON.stringify(input.body) : undefined,
    // Fixed API origin; a redirect must never replay the key or a billed capture.
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    throw await readScreenshotRunError(response, input.phase ?? "execute", signal);
  }
  return response;
}

function requestScreenshotRunJson(
  context: ApiKeyProviderContext,
  input: ScreenshotRunRequest,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: providerName, timeoutMs }, async (signal) => {
    const response = await openScreenshotRun(context, input, signal);
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: `${providerName} returned invalid JSON`,
    });
    return requiredResponseRecord(payload, `${providerName} response`);
  });
}

/** Account endpoints wrap their payload in `data`. */
async function requestAccountData(
  context: ApiKeyProviderContext,
  path: string,
  phase?: ProviderRequestPhase,
): Promise<Record<string, unknown>> {
  const payload = await requestScreenshotRunJson(context, { path, phase });
  return requiredResponseRecord(payload.data, `${providerName} response data`);
}

/** API errors are `{ error: { code, message, status, details? } }`, with messages per field in `details`. */
async function readScreenshotRunError(
  response: Response,
  phase: ProviderRequestPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const summary = optionalString(error?.message) ?? `${providerName} request failed with HTTP ${response.status}`;
  // The field messages name the option that is wrong or that the plan does not include.
  const fields = Object.entries(optionalRecord(error?.details) ?? {}).flatMap(([field, messages]) => {
    const text = looseArray(messages).map(optionalString).filter(Boolean).join(" ");
    return text && text !== summary ? [`${field}: ${text}`] : [];
  });
  const message = fields.length > 0 ? `${summary} (${fields.join("; ")})` : summary;
  // A key that is refused while it is being connected is a form error, not a reason to reconnect.
  const refusedKey = response.status === 401 || response.status === 403;
  const status = phase === "validate" && refusedKey ? 400 : response.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

const screenshotRunActionHandlers: ProviderActionHandlers<typeof service, ScreenshotRunActionHandler> = {
  capture_screenshot(input, context) {
    const transitFiles = context.transitFiles;
    if (!transitFiles) {
      // Checked before the request, so that a capture that cannot be stored is never billed.
      throw new ProviderRequestError(503, `Capturing with ${providerName} requires transit file storage.`);
    }
    const waitSeconds =
      (optionalInteger(input.timeout) ?? defaultPageTimeoutSeconds) + (optionalInteger(input.delay) ?? 0);
    return runProviderRequest(
      { signal: context.signal, label: providerName, timeoutMs: (waitSeconds + captureGraceSeconds) * 1000 },
      async (signal) => {
        const response = await openScreenshotRun(context, { path: "/screenshots/capture", body: input }, signal);
        const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
        const extension = fileExtensions[mimeType];
        if (!extension) {
          void response.body?.cancel().catch(() => undefined);
          throw providerResponseError(`${providerName} returned ${mimeType || "no content type"} instead of a capture`);
        }
        const name = `screenshot.${extension}`;
        const upload = await storeResponseInTransit(response, transitFiles, {
          name,
          mimeType,
          fieldName: `${providerName} capture`,
          createError: (message) => new ProviderRequestError(413, message),
          signal,
        });
        if (upload.sizeBytes === 0) {
          await transitFiles.delete(upload.fileId).catch(() => undefined);
          throw providerResponseError(`${providerName} returned an empty capture`);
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
  get_page_markdown(input, context) {
    return requestScreenshotRunJson(context, { path: "/markdown", body: input }, markdownTimeoutMs);
  },
  get_account(_input, context) {
    return requestAccountData(context, "/account");
  },
  get_usage(_input, context) {
    return requestAccountData(context, "/account/usage");
  },
};

// No generic proxy: the same key can delete screenshots and the whole account.
export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, screenshotRunActionHandlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await requestAccountData({ apiKey: input.apiKey, fetcher, signal }, "/account", "validate");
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
