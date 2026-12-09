import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalInteger, optionalRawString, optionalString } from "../../core/cast.ts";
import { encodePathSegment, queryParams } from "../../core/request.ts";
import { createJsonRequestError } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  parseProviderJsonBodyText,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import { browserStatuses, browserTypes, plans } from "./contract.ts";

const service = "cloudbrowser";
const apiBaseUrl = "https://cloudbrowser.tv/api/v1";
const providerName = "Cloudbrowser";
// Inventory pages may contain up to 100 browser records; bound the upstream metadata before projection.
const maxInventoryResponseBytes = 4 * 1024 * 1024;

interface BrowserRequest {
  path: string;
  query?: Record<string, QueryValue>;
  phase?: ProviderRequestPhase;
}

function requestCloudbrowser(context: ApiKeyProviderContext, input: BrowserRequest): Promise<unknown> {
  return runProviderRequest({ label: providerName, signal: context.signal }, async (signal) => {
    const url = new URL(`${apiBaseUrl}${input.path}`);
    for (const [key, value] of Object.entries(queryParams(input.query ?? {}))) {
      url.searchParams.set(key, value);
    }
    const response = await context.fetcher(url.toString(), {
      method: "GET",
      headers: {
        "authorization": `Bearer ${context.apiKey}`,
        "accept": "application/json",
        "user-agent": providerUserAgent,
      },
      signal,
    });
    if (!response.ok) {
      // Do not forward upstream error bodies containing workspace data. Cleanup must not change the status.
      await response.body?.cancel().catch(() => {});
      if (response.status === 401) {
        throw new ProviderRequestError(
          input.phase === "validate" ? 400 : 401,
          "Cloudbrowser token is invalid, expired or revoked; replace the stored token.",
        );
      }
      if (response.status === 403) {
        throw new ProviderRequestError(
          input.phase === "validate" ? 400 : 403,
          "Cloudbrowser token does not authorize this read; check rest:read permission and workspace access.",
        );
      }
      if (response.status === 404) throw new ProviderRequestError(404, "Cloudbrowser resource not found");
      const fallback = createJsonRequestError(providerName, response.status, undefined, input.phase ?? "execute");
      throw new ProviderRequestError(fallback.status, fallback.message, withRetryAfterSeconds(response));
    }
    const text = await readProviderTextBody(
      response,
      "Cloudbrowser metadata response",
      maxInventoryResponseBytes,
      signal,
    );
    return parseProviderJsonBodyText(text, {
      emptyBody: null,
      invalidJsonMessage: "Cloudbrowser returned invalid JSON",
    });
  });
}

// Deliberately expose inventory only, not networking configuration or other browser metadata.
function browserInventory(payload: unknown) {
  const item = requiredResponseRecord(payload, "Cloudbrowser browser");
  const id = optionalString(item.id);
  const name = optionalRawString(item.name);
  const status = optionalRawString(item.status);
  const browserType = optionalRawString(item.browserType);
  if (!id || name === undefined || !status || !browserStatuses.includes(status)) {
    throw providerResponseError("Cloudbrowser returned incomplete or invalid browser inventory");
  }
  if (item.browserType !== undefined && (!browserType || !browserTypes.includes(browserType))) {
    throw providerResponseError("Cloudbrowser returned an invalid browser type");
  }
  return { id, name, status, browserType };
}

async function listBrowsers(
  context: ApiKeyProviderContext,
  input: Record<string, unknown>,
  phase?: ProviderRequestPhase,
) {
  const cursor = optionalRawString(input.cursor);
  if (cursor !== undefined && !cursor.trim()) throw providerInputError("cursor must be nonempty");
  const result = requiredResponseRecord(
    await requestCloudbrowser(context, {
      path: "/browsers",
      query: { cursor, limit: optionalInteger(input.limit) },
      phase,
    }),
    "Cloudbrowser browser list",
  );
  if (!Array.isArray(result.items)) throw providerResponseError("Cloudbrowser returned an invalid browser list");
  const nextCursor = result.nextCursor === null ? null : optionalRawString(result.nextCursor);
  if (nextCursor !== null && !nextCursor?.trim()) {
    throw providerResponseError("Cloudbrowser returned an invalid continuation cursor");
  }
  return { items: result.items.map(browserInventory), nextCursor };
}

const actionHandlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  list_browsers(input, context) {
    return listBrowsers(context, input);
  },
  async get_browser(input, context) {
    const id = requiredInputString(input.browserId, "browserId");
    if (id === "." || id === ".." || id.includes("/") || id.includes("\\")) {
      throw providerInputError("browserId must be a single path segment");
    }
    return browserInventory(await requestCloudbrowser(context, { path: `/browsers/${encodePathSegment(id)}` }));
  },
  async get_usage(_input, context) {
    const result = requiredResponseRecord(await requestCloudbrowser(context, { path: "/usage" }), "Cloudbrowser usage");
    const plan = optionalRawString(result.plan);
    const activeBrowsers = optionalInteger(result.activeBrowsers);
    const runningBrowsers = optionalInteger(result.runningBrowsers);
    const concurrencyLimit = optionalInteger(result.concurrencyLimit);
    const includedSeconds = optionalInteger(result.includedSeconds);
    const usedSeconds = optionalInteger(result.usedSeconds);
    const remainingSeconds = optionalInteger(result.remainingSeconds);
    if (
      !plan ||
      !plans.includes(plan) ||
      [activeBrowsers, runningBrowsers, concurrencyLimit, includedSeconds, usedSeconds, remainingSeconds].some(
        (value) => value === undefined || value < 0,
      )
    ) {
      throw providerResponseError("Cloudbrowser returned incomplete or invalid usage metrics");
    }
    return { plan, activeBrowsers, runningBrowsers, concurrencyLimit, includedSeconds, usedSeconds, remainingSeconds };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, actionHandlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    await listBrowsers({ apiKey: input.apiKey, fetcher, signal }, { limit: 1 }, "validate");
    return { metadata: { validationEndpoint: "/browsers" } };
  },
};
