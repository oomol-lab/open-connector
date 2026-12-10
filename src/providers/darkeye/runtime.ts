import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { looseArray, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload } from "../http-json-runtime.ts";
import {
  encodeNonDotPathSegment,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const hibrBaseUrl = "https://haveibeenransom.com";
const breachHouseBaseUrl = "https://breach.house";
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

type Product = "HaveIBeenRansom" | "Breach House";
type Category = "ransomware" | "breach" | "leads" | "stealer" | "combined";

/** Credentials and transport for one DarkEye call; each product has its own optional key. */
export interface DarkeyeRuntimeContext {
  hibrApiKey: string | undefined;
  breachHouseApiKey: string | undefined;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
}

interface Listing {
  product: Product;
  category: Category;
  id: string | null;
  title: string | null;
  website: string | null;
  group: string | null;
  country: string | null;
  discovered: string | null;
  indexed: string | null;
  postUrl: string | null;
  identitiesFound: number | null;
}

interface ProductLookup {
  records: Listing[];
  truncated: boolean;
}

interface ProductAttempt {
  product: Product;
  apiKey: string | undefined;
  search(apiKey: string): Promise<ProductLookup>;
}

/** Breach House record categories, keyed by the path segment and search section that name them. */
const breachHouseCategories: Record<string, Category> = {
  ransomware: "ransomware",
  breaches: "breach",
  leads: "leads",
  stealers: "stealer",
};

const hibrRecordDatasetPaths: Record<string, string> = {
  all: "fulldata",
  ransomware: "fullransom",
  breach: "fullbreach",
};

export const darkeyeActionHandlers: ProviderActionHandlers<"darkeye", ProviderRuntimeHandler<DarkeyeRuntimeContext>> = {
  async search_exposure(input, context) {
    const { value, type } = readQuery(input.query);
    const maxPages = optionalInteger(input.maxPages) ?? 1;
    const limit = optionalInteger(input.limit) ?? 25;
    const attempts: ProductAttempt[] = [
      {
        product: "HaveIBeenRansom",
        apiKey: context.hibrApiKey,
        async search(apiKey) {
          const records: Listing[] = [];
          let truncated = false;
          for (const dataset of ["ransomware", "breach"]) {
            const lookup = await hibrMetadataPages(type, value, dataset, maxPages, apiKey, context);
            records.push(...lookup.records);
            truncated ||= lookup.truncated;
          }
          return { records, truncated };
        },
      },
      {
        product: "Breach House",
        apiKey: context.breachHouseApiKey,
        async search(apiKey) {
          const search = await breachHouseSearch(value, limit, apiKey, context);
          return { records: search.records, truncated: search.truncated };
        },
      },
    ];

    const records: Listing[] = [];
    const products: Record<string, unknown>[] = [];
    const failures: ProviderRequestError[] = [];
    for (const { product, apiKey, search } of attempts) {
      if (!apiKey) {
        products.push({ product, status: "skipped", truncated: false, error: null });
        continue;
      }
      try {
        const lookup = await search(apiKey);
        records.push(...lookup.records);
        products.push({ product, status: "ok", truncated: lookup.truncated, error: null });
      } catch (error) {
        if (!(error instanceof ProviderRequestError)) {
          throw error;
        }
        failures.push(error);
        products.push({ product, status: "failed", truncated: false, error: error.message });
      }
    }
    // When no product answered, raise the first failure so its HTTP status reaches the caller.
    if (failures.length > 0 && !products.some((result) => result.status === "ok")) {
      throw failures[0];
    }
    return { query: value, queryType: type, records, products };
  },

  async hibr_search_metadata(input, context) {
    const apiKey = requireKey(context.hibrApiKey, "HaveIBeenRansom");
    const dataset = optionalString(input.dataset);
    const page = optionalInteger(input.page) ?? 1;
    const url = hibrSearchUrl("metadata", input, `/${page}`);
    if (dataset) {
      url.searchParams.set("dataset", dataset);
    }
    const body = requiredResponseRecord(await requestJson("HaveIBeenRansom", url, apiKey, context), "HaveIBeenRansom");
    const category = hibrCategory(dataset);
    const pagination = optionalRecord(body.pagination);
    return {
      records: arrayPayload(body.results, "HaveIBeenRansom results").map((item) =>
        readListing("HaveIBeenRansom", category, item),
      ),
      currentPage: optionalInteger(pagination?.current_page) ?? null,
      totalPages: optionalInteger(pagination?.total_pages) ?? null,
      totalSources: optionalInteger(pagination?.total_sources) ?? null,
      hasNext: pagination?.has_next === true,
    };
  },

  async hibr_search_records(input, context) {
    const apiKey = requireKey(context.hibrApiKey, "HaveIBeenRansom");
    const dataset = optionalString(input.dataset) ?? "all";
    const idSource = optionalString(input.idSource);
    const idSuffix = idSource ? `/${encodeNonDotPathSegment(idSource)}` : "";
    const url = hibrSearchUrl(hibrRecordDatasetPaths[dataset] ?? "fulldata", input, idSuffix);
    setCursorParams(url, input);
    const body = requiredResponseRecord(await requestJson("HaveIBeenRansom", url, apiKey, context), "HaveIBeenRansom");
    const category = hibrCategory(dataset === "all" ? undefined : dataset);
    return {
      items: arrayPayload(body.data, "HaveIBeenRansom results").map((item) =>
        keyedItem("HaveIBeenRansom", category, item),
      ),
      hasNextPage: body.has_next_page === true,
      searchAfter: cursorString(body.search_after),
      totalHits: optionalInteger(body.total_hits) ?? null,
    };
  },

  async hibr_search_stealers(input, context) {
    const apiKey = requireKey(context.hibrApiKey, "HaveIBeenRansom");
    const url = hibrSearchUrl("fullstealer", input, "");
    setCursorParams(url, input);
    const body = requiredResponseRecord(await requestJson("HaveIBeenRansom", url, apiKey, context), "HaveIBeenRansom");
    const mode = optionalString(body.mode);
    if (!mode) throw providerResponseError("HaveIBeenRansom omitted the stealer search mode");
    const items = mode === "fragments" ? body.matches : body.data;
    return {
      mode,
      items: arrayPayload(items, "HaveIBeenRansom results").map((item) =>
        keyedItem("HaveIBeenRansom", "stealer", item),
      ),
      hasNextPage: body.has_next_page === true,
      searchAfter: cursorString(body.search_after),
      totalHits: optionalInteger(body.total_hits) ?? optionalInteger(body.total_docs) ?? null,
    };
  },

  async hibr_domain_overview(input, context) {
    const apiKey = requireKey(context.hibrApiKey, "HaveIBeenRansom");
    const domain = requiredInputString(input.domain, "domain");
    const url = new URL(`/api/domain_overview/${encodeNonDotPathSegment(domain)}`, hibrBaseUrl);
    const body = requiredResponseRecord(await requestJson("HaveIBeenRansom", url, apiKey, context), "HaveIBeenRansom");
    return {
      domain: optionalString(body.domain) ?? null,
      isDemo: body.is_demo === true,
      totalExposures: optionalInteger(body.total_exposures) ?? null,
      exposures: optionalRecord(body.exposures) ?? {},
    };
  },

  async breach_house_search(input, context) {
    const apiKey = requireKey(context.breachHouseApiKey, "Breach House");
    const query = requiredInputString(input.query, "query");
    const search = await breachHouseSearch(query, optionalInteger(input.limit) ?? 25, apiKey, context);
    return { records: search.records, totals: search.totals };
  },

  async breach_house_get_record(input, context) {
    const apiKey = requireKey(context.breachHouseApiKey, "Breach House");
    const section = requiredInputString(input.category, "category");
    const category = breachHouseCategories[section];
    if (!category) {
      throw providerInputError("category must be ransomware, breaches, leads or stealers.");
    }
    const id = requiredInputString(input.id, "id");
    const url = new URL(`/api/v1/${section}/${encodeNonDotPathSegment(id)}`, breachHouseBaseUrl);
    const body = await requestJson("Breach House", url, apiKey, context);
    return { item: keyedItem("Breach House", category, body) };
  },
};

function requireKey(apiKey: string | undefined, product: Product): string {
  if (!apiKey) {
    throw new ProviderRequestError(401, `Add a ${product} API key to the DarkEye credential to use this action.`);
  }
  return apiKey;
}

function hibrCategory(dataset: string | undefined): Category {
  return dataset === "ransomware" ? "ransomware" : dataset === "breach" ? "breach" : "combined";
}

/** Read the query as an email address or a domain, lowercased; a trailing dot is dropped from a domain. */
function readQuery(value: unknown): { value: string; type: "email" | "domain" } {
  const query = requiredInputString(value, "query").toLowerCase();
  if (query.includes("@")) {
    if (!emailPattern.test(query)) {
      throw providerInputError("query must be an email address or a domain.");
    }
    return { value: query, type: "email" };
  }
  const domain = query.replace(/\.$/, "");
  if (!domainPattern.test(domain)) {
    throw providerInputError("query must be an email address or a domain.");
  }
  return { value: domain, type: "domain" };
}

/** Build `/api/<endpoint>/<fields>/<term><suffix>` from the shared fields and term inputs. */
function hibrSearchUrl(endpoint: string, input: Record<string, unknown>, suffix: string): URL {
  const fields = looseArray(input.fields).filter((field): field is string => typeof field === "string" && field !== "");
  if (fields.length === 0) {
    throw providerInputError("fields must list at least one field.");
  }
  const term = requiredInputString(input.term, "term");
  return new URL(
    `/api/${endpoint}/${fields.map(encodeNonDotPathSegment).join(",")}/${encodeNonDotPathSegment(term)}${suffix}`,
    hibrBaseUrl,
  );
}

function setCursorParams(url: URL, input: Record<string, unknown>): void {
  const searchAfter = optionalString(input.searchAfter);
  const sort = optionalString(input.sort);
  if (searchAfter) {
    url.searchParams.set("search_after", searchAfter);
  }
  if (sort) {
    url.searchParams.set("sort", sort);
  }
}

/** The cursor is an integer without sort and an opaque string with it; both are handed back as text. */
function cursorString(value: unknown): string | null {
  return typeof value === "number" ? String(value) : (optionalString(value) ?? null);
}

/** Read up to maxPages pages of HaveIBeenRansom metadata for one dataset. */
async function hibrMetadataPages(
  type: string,
  term: string,
  dataset: string,
  maxPages: number,
  apiKey: string,
  context: DarkeyeRuntimeContext,
): Promise<ProductLookup> {
  const category = hibrCategory(dataset);
  const records = new Map<string, Listing>();
  for (let page = 1; page <= maxPages; page++) {
    const url = new URL(`/api/metadata/${type}/${encodeNonDotPathSegment(term)}/${page}`, hibrBaseUrl);
    url.searchParams.set("dataset", dataset);
    const body = requiredResponseRecord(await requestJson("HaveIBeenRansom", url, apiKey, context), "HaveIBeenRansom");
    for (const item of arrayPayload(body.results, "HaveIBeenRansom results")) {
      const listing = readListing("HaveIBeenRansom", category, item);
      records.set(listing.id ?? `${page}:${records.size}`, listing);
    }
    if (optionalRecord(body.pagination)?.has_next !== true) {
      return { records: [...records.values()], truncated: false };
    }
  }
  return { records: [...records.values()], truncated: true };
}

/** Search Breach House, whose four sections each hold `{ total, results }`. */
async function breachHouseSearch(
  query: string,
  limit: number,
  apiKey: string,
  context: DarkeyeRuntimeContext,
): Promise<ProductLookup & { totals: Record<string, number> }> {
  const url = new URL("/api/v1/search", breachHouseBaseUrl);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  const body = requiredResponseRecord(await requestJson("Breach House", url, apiKey, context), "Breach House");
  const records: Listing[] = [];
  const totals: Record<string, number> = {};
  let truncated = false;
  for (const [section, category] of Object.entries(breachHouseCategories)) {
    const results = optionalRecord(body[section]);
    if (!results || !Array.isArray(results.results) || typeof results.total !== "number") {
      throw providerResponseError(`Breach House returned an unexpected ${section} section`);
    }
    totals[section] = results.total;
    truncated ||= results.total > results.results.length;
    for (const item of results.results) {
      records.push(readListing("Breach House", category, item));
    }
  }
  return { records, truncated, totals };
}

function readListing(product: Product, category: Category, item: unknown): Listing {
  const record = requiredResponseRecord(item, `${product} record`);
  // Breach House sends numeric ids for ransomware victims and string ids elsewhere.
  const id = record.id ?? record.victim_id;
  return {
    product,
    category,
    id: typeof id === "number" ? String(id) : (optionalString(id) ?? null),
    title: optionalString(record.post_title) ?? null,
    website: optionalString(record.website) ?? null,
    group: optionalString(record.group_name) ?? null,
    country: optionalString(record.country) ?? null,
    discovered: optionalString(record.discovered) ?? null,
    indexed: optionalString(record.indexed) ?? null,
    postUrl: optionalString(record.post_url) ?? null,
    identitiesFound: optionalInteger(record["Identities Found"]) ?? null,
  };
}

function keyedItem(product: Product, category: Category, item: unknown): Record<string, unknown> {
  return { product, category, record: requiredResponseRecord(item, `${product} record`) };
}

async function requestJson(label: Product, url: URL, apiKey: string, context: DarkeyeRuntimeContext): Promise<unknown> {
  return runProviderRequest({ label, signal: context.signal }, async (signal) => {
    const response = await context.fetcher(url.toString(), {
      headers: { "accept": "application/json", "authorization": `Bearer ${apiKey}`, "user-agent": providerUserAgent },
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: `${label} returned invalid JSON`,
      invalidJsonFallback: response.ok ? undefined : (text) => text.slice(0, 500),
    });
    if (!response.ok) {
      const error = optionalRecord(payload);
      const message =
        optionalString(error?.message) ??
        optionalString(error?.error) ??
        `${label} request failed with HTTP ${response.status}`;
      throw new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
    }
    return payload;
  });
}

export async function validateBreachHouseKey(
  apiKey: string,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): Promise<void> {
  await requestJson("Breach House", new URL("/api/v1/me", breachHouseBaseUrl), apiKey, {
    hibrApiKey: undefined,
    breachHouseApiKey: apiKey,
    fetcher,
    signal,
  });
}
