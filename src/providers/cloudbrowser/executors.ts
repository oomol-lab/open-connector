import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalInteger, optionalRawString, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { arrayPayload, createJsonRequestError, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  requiredInputString,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "cloudbrowser";
const apiBaseUrl = "https://cloudbrowser.tv/api/v1";
const providerName = "Cloudbrowser";

interface BrowserRequest {
  path: string;
  query?: Record<string, QueryValue>;
  phase?: ProviderRequestPhase;
}

function requestCloudbrowser(context: ApiKeyProviderContext, input: BrowserRequest): Promise<unknown> {
  return runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      fetcher: context.fetcher,
      headers: { authorization: `Bearer ${context.apiKey}` },
      signal,
      path: input.path,
      query: input.query,
      phase: input.phase,
      async readError(response, phase) {
        // Keep a missing browser distinguishable from malformed input without forwarding workspace data.
        await response.body?.cancel();
        if (response.status === 401) {
          return new ProviderRequestError(
            phase === "validate" ? 400 : 401,
            "Cloudbrowser token is invalid, expired or revoked; replace the stored token.",
          );
        }
        if (response.status === 403) {
          return new ProviderRequestError(
            phase === "validate" ? 400 : 403,
            "Cloudbrowser token does not authorize this read; check rest:read permission and workspace access.",
          );
        }
        if (response.status === 404) return new ProviderRequestError(404, "Cloudbrowser resource not found");
        return createJsonRequestError(providerName, response.status, undefined, phase);
      },
    }),
  );
}

// Deliberately expose inventory only, not networking configuration or other browser metadata.
function browserInventory(payload: unknown) {
  const item = objectPayload(payload, "Cloudbrowser browser");
  const id = optionalString(item.id);
  const name = optionalRawString(item.name);
  const status = optionalString(item.status);
  if (!id || name === undefined || !status) {
    throw new ProviderRequestError(502, "Cloudbrowser returned incomplete browser inventory");
  }
  return { id, name, status, browserType: optionalString(item.browserType) };
}

async function listBrowsers(
  context: ApiKeyProviderContext,
  input: Record<string, unknown>,
  phase?: ProviderRequestPhase,
) {
  const result = objectPayload(
    await requestCloudbrowser(context, {
      path: "/browsers",
      query: { cursor: optionalRawString(input.cursor), limit: optionalInteger(input.limit) },
      phase,
    }),
    "Cloudbrowser browser list",
  );
  return {
    items: arrayPayload(result.items, "Cloudbrowser browser list items").map(browserInventory),
    nextCursor: optionalRawString(result.nextCursor) ?? null,
  };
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
    const result = objectPayload(await requestCloudbrowser(context, { path: "/usage" }), "Cloudbrowser usage");
    return {
      plan: optionalString(result.plan),
      activeBrowsers: optionalInteger(result.activeBrowsers),
      runningBrowsers: optionalInteger(result.runningBrowsers),
      concurrencyLimit: optionalInteger(result.concurrencyLimit),
      includedSeconds: optionalInteger(result.includedSeconds),
      usedSeconds: optionalInteger(result.usedSeconds),
      remainingSeconds: optionalInteger(result.remainingSeconds),
    };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, actionHandlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    await listBrowsers({ apiKey: input.apiKey, fetcher, signal }, { limit: 1 }, "validate");
    return { metadata: { validationEndpoint: "/browsers" } };
  },
};
