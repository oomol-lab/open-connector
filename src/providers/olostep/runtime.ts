import type { CredentialValidationResult, CredentialValidatorOptions } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { optionalRawString, optionalRecord, optionalString } from "../../core/cast.ts";
import {
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const olostepApiBaseUrl = "https://api.olostep.com";

const validationPath = "/v1/schedules";
// Slow or very large pages can take longer than the shared 30 second default.
const scrapeTimeoutMs = 120_000;

type OlostepActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface OlostepCredentialInput {
  apiKey: string;
}

interface OlostepRequest {
  path: string;
  body: Record<string, unknown>;
  timeoutMs?: number;
}

interface OlostepSearchResult {
  url: string;
  title: string;
  description: string;
  published_at: string | null;
}

export const olostepActionHandlers: ProviderActionHandlers<"olostep", OlostepActionHandler> = {
  async search(input, context) {
    const query = requiredInputString(input.query, "query");
    const data = await postOlostep(context, {
      path: "/v1/searches",
      body: {
        query,
        limit: input.limit,
        include_domains: input.include_domains,
        exclude_domains: input.exclude_domains,
      },
    });
    const links = requiredResponseRecord(data.result, "Olostep search result").links;
    if (!Array.isArray(links)) {
      throw providerResponseError("Olostep search response has no links list");
    }
    return { query, results: links.flatMap(normalizeSearchResult) };
  },
  async scrape(input, context) {
    const url = requiredInputString(input.url, "url");
    const format = optionalString(input.format) ?? "markdown";
    const data = await postOlostep(context, {
      path: "/v1/scrapes",
      body: {
        url_to_scrape: url,
        formats: [format],
        wait_before_scraping: input.wait_before_scraping,
        country: input.country,
      },
      timeoutMs: scrapeTimeoutMs,
    });
    const result = requiredResponseRecord(data.result, "Olostep scrape result");
    const content = optionalRawString(result[`${format}_content`]);
    const contentUrl = optionalString(result[`${format}_hosted_url`]) ?? null;
    if (content === undefined && contentUrl === null) {
      throw providerResponseError(`Olostep returned no ${format} content for this page`);
    }
    return {
      id: optionalString(data.id) ?? "",
      url,
      content: content ?? "",
      content_url: contentUrl,
      size_exceeded: result.size_exceeded === true,
    };
  },
};

/**
 * Validate a key by listing schedules, which uses no credits and answers 401 for an unknown key.
 */
export async function validateOlostepCredential(
  input: OlostepCredentialInput,
  options: CredentialValidatorOptions,
): Promise<CredentialValidationResult> {
  await runProviderRequest({ signal: options.signal, label: "Olostep" }, async (signal) => {
    const response = await options.fetcher(new URL(validationPath, olostepApiBaseUrl), {
      headers: olostepHeaders(input.apiKey),
      signal,
    });
    if (!response.ok) {
      const error = await readOlostepError(response, signal);
      // A rejected key while connecting is a form error, not a reconnect prompt.
      const rejectedKey = response.status === 401 || response.status === 403;
      throw rejectedKey ? new ProviderRequestError(400, error.message, error.details) : error;
    }
    await response.body?.cancel().catch(() => undefined);
  });
  return {
    profile: { accountId: "olostep-api-key", displayName: "Olostep API Key" },
    metadata: { apiBaseUrl: olostepApiBaseUrl, validationEndpoint: validationPath },
  };
}

function normalizeSearchResult(value: unknown): OlostepSearchResult[] {
  const link = optionalRecord(value);
  const url = optionalString(link?.url);
  if (!link || !url) return [];
  return [
    {
      url,
      title: optionalString(link.title) ?? "",
      description: optionalString(link.description) ?? "",
      published_at: optionalString(link.published_at) ?? null,
    },
  ];
}

function olostepHeaders(apiKey: string): Headers {
  return new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${apiKey}`,
    "user-agent": providerUserAgent,
  });
}

async function postOlostep(context: ApiKeyProviderContext, request: OlostepRequest): Promise<Record<string, unknown>> {
  const headers = olostepHeaders(context.apiKey);
  headers.set("content-type", "application/json");
  return runProviderRequest(
    { signal: context.signal, label: "Olostep", timeoutMs: request.timeoutMs },
    async (signal) => {
      const response = await context.fetcher(new URL(request.path, olostepApiBaseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify(request.body),
        signal,
      });
      if (!response.ok) {
        throw await readOlostepError(response, signal);
      }
      const payload = await readProviderJsonBody(response, {
        emptyBody: {},
        invalidJsonMessage: "Olostep returned malformed JSON",
      });
      return requiredResponseRecord(payload, "Olostep response");
    },
  );
}

async function readOlostepError(response: Response, signal: AbortSignal): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "Olostep", signal);
  const error = optionalRecord(payload);
  const message =
    optionalString(error?.detail) ??
    optionalString(error?.title) ??
    optionalString(error?.message) ??
    `Olostep request failed with HTTP ${response.status}`;
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
