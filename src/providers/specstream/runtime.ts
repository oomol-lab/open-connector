import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalRawString,
  optionalRecord,
  optionalString,
} from "../../core/cast.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const specstreamApiBaseUrl = "https://api.specstream.ai";

const validationPath = "/v1/me";
const defaultMaxResults = 10;

type SpecstreamPhase = "validate" | "execute";
type SpecstreamActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface SpecstreamRequest {
  method: "GET" | "POST";
  path: string;
  query?: URLSearchParams;
  body?: Record<string, unknown>;
  phase?: SpecstreamPhase;
}

interface SpecstreamSearchResult {
  url: string;
  title: string;
  snippet: string;
  published: string | null;
}

interface SpecstreamExtractedPage {
  url: string;
  final_url: string;
  title: string;
  text: string;
  text_truncated: boolean | null;
  published: string | null;
}

interface SpecstreamFailedPage {
  url: string;
  status: string;
  reason: string;
}

export const specstreamActionHandlers: ProviderActionHandlers<"specstream", SpecstreamActionHandler> = {
  async search(input, context) {
    const query = requiredInputString(input.query, "query");
    const data = await requestSpecstream(context, {
      method: "GET",
      path: "/v1/web-search",
      query: buildSearchQuery(query, input),
    });
    return {
      query: optionalString(data.query) ?? query,
      results: looseArray(data.sources).flatMap(normalizeSearchResult),
    };
  },
  async extract(input, context) {
    const data = await requestSpecstream(context, {
      method: "POST",
      path: "/v1/extract",
      body: { urls: input.urls, format: optionalString(input.format) ?? "markdown" },
    });
    const results: SpecstreamExtractedPage[] = [];
    const failedResults: SpecstreamFailedPage[] = [];
    for (const item of looseArray(data.results)) {
      const page = optionalRecord(item);
      const url = optionalString(page?.url);
      if (!page || !url) continue;
      // Per-URL failures arrive as HTTP 200 with a status other than ok and a reason.
      const status = optionalString(page.status) ?? "failed";
      if (status === "ok") {
        results.push({
          url,
          final_url: optionalString(page.final_url) ?? url,
          title: optionalString(page.title) ?? "",
          text: optionalRawString(page.text) ?? "",
          text_truncated: optionalBoolean(page.text_truncated) ?? null,
          published: optionalString(page.published) ?? null,
        });
      } else {
        failedResults.push({ url, status, reason: optionalString(page.reason) ?? status });
      }
    }
    return { results, failed_results: failedResults };
  },
};

/**
 * Validate a key against the free account endpoint, which answers 401 for an unknown key.
 */
export async function validateSpecstreamCredential(
  input: { apiKey: string },
  options: { fetcher: typeof fetch; signal?: AbortSignal },
): Promise<CredentialValidationResult> {
  await requestSpecstream(
    { apiKey: input.apiKey, fetcher: options.fetcher, signal: options.signal },
    { method: "GET", path: validationPath, phase: "validate" },
  );
  return {
    profile: { accountId: "specstream-api-key", displayName: "SpecStream API Key" },
    metadata: { apiBaseUrl: specstreamApiBaseUrl, validationEndpoint: validationPath },
  };
}

function buildSearchQuery(query: string, input: Record<string, unknown>): URLSearchParams {
  const params = new URLSearchParams({
    q: query,
    num: String(optionalInteger(input.max_results) ?? defaultMaxResults),
    speed: optionalString(input.speed) ?? "fast",
  });
  const country = optionalString(input.country);
  if (country) params.set("country", country);
  const language = optionalString(input.language);
  if (language) params.set("language", language);
  const news = optionalBoolean(input.news);
  if (news !== undefined) params.set("news", String(news));
  // The GET form takes domain filters as repeated parameters.
  for (const domain of looseArray(input.include_domains)) {
    const value = optionalString(domain);
    if (value) params.append("include_domains", value);
  }
  for (const domain of looseArray(input.exclude_domains)) {
    const value = optionalString(domain);
    if (value) params.append("exclude_domains", value);
  }
  return params;
}

function normalizeSearchResult(value: unknown): SpecstreamSearchResult[] {
  const source = optionalRecord(value);
  const url = optionalString(source?.url);
  if (!source || !url) return [];
  const highlights = looseArray(source.highlights).flatMap((item) => optionalString(item) ?? []);
  return [
    {
      url,
      title: optionalString(source.title) ?? "",
      snippet: optionalString(source.snippet) ?? highlights.join(" "),
      published: optionalString(source.published) ?? null,
    },
  ];
}

async function requestSpecstream(
  context: ApiKeyProviderContext,
  request: SpecstreamRequest,
): Promise<Record<string, unknown>> {
  const url = new URL(request.path, specstreamApiBaseUrl);
  if (request.query) url.search = request.query.toString();
  const headers = new Headers({
    "accept": "application/json",
    "authorization": `Bearer ${context.apiKey}`,
    "user-agent": providerUserAgent,
  });
  if (request.body) headers.set("content-type", "application/json");
  return runProviderRequest({ signal: context.signal, label: "SpecStream" }, async (signal) => {
    const response = await context.fetcher(url, {
      method: request.method,
      headers,
      body: request.body ? JSON.stringify(request.body) : undefined,
      signal,
    });
    if (!response.ok) {
      throw await readSpecstreamError(response, request.phase ?? "execute", signal);
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: {},
      invalidJsonMessage: "SpecStream returned malformed JSON",
    });
    // Every successful response is wrapped in a data envelope.
    return requiredResponseRecord(optionalRecord(payload)?.data, "SpecStream response data");
  });
}

async function readSpecstreamError(
  response: Response,
  phase: SpecstreamPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "SpecStream", signal);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message = optionalString(error?.message) ?? `SpecStream request failed with HTTP ${response.status}`;
  // A rejected key while connecting is a form error, not a reconnect prompt.
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
