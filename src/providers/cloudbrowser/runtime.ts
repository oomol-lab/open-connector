import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { compactObject, nullableString, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import {
  encodeNonDotPathSegment,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  setSearchParams,
} from "../provider-runtime.ts";

export const cloudbrowserOrigin: string = "https://cloudbrowser.tv";
export const cloudbrowserApiBaseUrl: string = `${cloudbrowserOrigin}/api/v1`;
export const cloudbrowserValidationPath: string = "/api/v1/browsers";

type CloudbrowserRequestPhase = "validate" | "execute";

interface CloudbrowserContext {
  apiKey: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
}

interface CloudbrowserRequest {
  path: string;
  query?: Record<string, string | undefined>;
}

type CloudbrowserActionHandler = (input: Record<string, unknown>, context: CloudbrowserContext) => Promise<unknown>;

export const cloudbrowserActionHandlers: ProviderActionHandlers<"cloudbrowser", CloudbrowserActionHandler> = {
  list_browsers(input, context) {
    return listCloudbrowserBrowsers(input, context);
  },
  get_browser(input, context) {
    return getCloudbrowserBrowser(input, context);
  },
  get_usage(_input, context) {
    return getCloudbrowserUsage(context);
  },
};

export async function validateCloudbrowserCredential(
  input: { apiKey: string },
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  await requestCloudbrowserJson(
    {
      path: cloudbrowserValidationPath,
      query: { limit: "1" },
    },
    {
      apiKey: requiredInputString(input.apiKey, "apiKey"),
      fetcher,
      signal,
    },
    "validate",
  );

  return {
    profile: {
      accountId: "cloudbrowser:api_token",
      displayName: "Cloudbrowser API Token",
    },
    metadata: {
      apiBaseUrl: cloudbrowserApiBaseUrl,
      validationEndpoint: `${cloudbrowserValidationPath}?limit=1`,
    },
  };
}

async function listCloudbrowserBrowsers(
  input: Record<string, unknown>,
  context: CloudbrowserContext,
): Promise<{ items: Array<Record<string, unknown>>; nextCursor: string | null }> {
  const payload = await requestCloudbrowserJson(
    {
      path: "/api/v1/browsers",
      query: compactObject({
        cursor: optionalString(input.cursor),
        limit: optionalInteger(input.limit)?.toString(),
      }),
    },
    context,
    "execute",
  );
  const record = requiredResponseRecord(payload, "Cloudbrowser browser list");
  if (!Array.isArray(record.items)) {
    throw providerResponseError("Cloudbrowser browser list is missing items");
  }

  return {
    items: record.items.map((item) => normalizeCloudbrowserBrowser(item)),
    nextCursor: nullableString(record.nextCursor) ?? null,
  };
}

async function getCloudbrowserBrowser(
  input: Record<string, unknown>,
  context: CloudbrowserContext,
): Promise<{ browser: Record<string, unknown> }> {
  const browserId = requiredInputString(input.browserId, "browserId");
  const payload = await requestCloudbrowserJson(
    {
      path: `/api/v1/browsers/${encodeNonDotPathSegment(browserId)}`,
    },
    context,
    "execute",
  );

  return {
    browser: normalizeCloudbrowserBrowser(payload),
  };
}

async function getCloudbrowserUsage(context: CloudbrowserContext): Promise<Record<string, unknown>> {
  const payload = await requestCloudbrowserJson(
    {
      path: "/api/v1/usage",
    },
    context,
    "execute",
  );
  const record = requiredResponseRecord(payload, "Cloudbrowser usage");

  return {
    plan: requiredResponseString(record.plan, "Cloudbrowser usage plan"),
    runningBrowsers: requiredResponseInteger(record.runningBrowsers, "Cloudbrowser usage runningBrowsers"),
    activeBrowsers: requiredResponseInteger(record.activeBrowsers, "Cloudbrowser usage activeBrowsers"),
    concurrencyLimit: requiredResponseInteger(record.concurrencyLimit, "Cloudbrowser usage concurrencyLimit"),
    includedSeconds: requiredResponseInteger(record.includedSeconds, "Cloudbrowser usage includedSeconds"),
    usedSeconds: requiredResponseInteger(record.usedSeconds, "Cloudbrowser usage usedSeconds"),
    remainingSeconds: requiredResponseInteger(record.remainingSeconds, "Cloudbrowser usage remainingSeconds"),
  };
}

function normalizeCloudbrowserBrowser(payload: unknown): Record<string, unknown> {
  const record = requiredResponseRecord(payload, "Cloudbrowser browser");
  return compactObject({
    id: requiredResponseString(record.id, "Cloudbrowser browser id"),
    name: requiredResponseString(record.name, "Cloudbrowser browser name"),
    status: requiredResponseString(record.status, "Cloudbrowser browser status"),
    browserType: optionalString(record.browserType),
    createdAt: optionalString(record.createdAt),
    updatedAt: optionalString(record.updatedAt),
    parentId: nullableString(record.parentId),
    runtimeGeneration: optionalInteger(record.runtimeGeneration),
    error: nullableString(record.error),
    pauseReason: nullableString(record.pauseReason),
  });
}

function requiredResponseInteger(value: unknown, label: string): number {
  const integer = optionalInteger(value);
  if (integer === undefined) {
    throw providerResponseError(`${label} is missing or invalid`);
  }
  return integer;
}

async function requestCloudbrowserJson<T>(
  request: CloudbrowserRequest,
  context: CloudbrowserContext,
  phase: CloudbrowserRequestPhase,
): Promise<T> {
  const url = new URL(request.path, cloudbrowserOrigin);
  setSearchParams(url, request.query ?? {});

  return runProviderRequest({ signal: context.signal, label: "Cloudbrowser" }, async (signal) => {
    const response = await context.fetcher(url, {
      method: "GET",
      headers: {
        "accept": "application/json",
        "authorization": `Bearer ${context.apiKey}`,
        "user-agent": providerUserAgent,
      },
      signal,
    });

    if (!response.ok) {
      const payload = await readProviderErrorBody(response, "Cloudbrowser", signal);
      throw createCloudbrowserError(response, payload, phase);
    }

    return (await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "Cloudbrowser returned invalid JSON",
    })) as T;
  });
}

function createCloudbrowserError(
  response: Response,
  payload: unknown,
  phase: CloudbrowserRequestPhase,
): ProviderRequestError {
  const message =
    extractCloudbrowserErrorMessage(payload) ?? `Cloudbrowser request failed with status ${response.status}`;

  if (response.status === 401 || response.status === 403) {
    return new ProviderRequestError(phase === "validate" ? 400 : 401, message, payload);
  }
  if (response.status === 429) {
    return new ProviderRequestError(429, message, payload);
  }
  if (response.status >= 400 && response.status < 500) {
    return new ProviderRequestError(response.status, message, payload);
  }
  return new ProviderRequestError(502, message, payload);
}

function extractCloudbrowserErrorMessage(payload: unknown): string | undefined {
  if (typeof payload === "string" && payload.trim() !== "") {
    return payload.trim();
  }

  const record = optionalRecord(payload);
  return optionalString(record?.message) ?? optionalString(record?.code);
}
