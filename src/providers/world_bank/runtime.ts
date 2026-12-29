import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import {
  looseArray,
  optionalInteger,
  optionalNumber,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  recordOrEmpty,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  providerUserAgent,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseString,
  runProviderRequest,
  setSearchParams,
} from "../provider-runtime.ts";

const worldBankUrl = "https://api.worldbank.org/v2";
/** The World Development Indicators. All collections together have more than 20,000 indicators. */
const mainSource = "2";
const valuesPerPage = "1000";
/** The years of a period without a start or an end. */
const firstYear = 1900;
const lastYear = 2200;
/** Enough for one page with every indicator of the main collection or with every country. */
const listPerPage = "5000";
/** Values of these groups come without the code of three letters that every other entry has. */
const incomeGroupCodes: Record<string, string> = { XD: "HIC", XM: "LIC", XN: "LMC", XT: "UMC", XY: "INX" };

interface WorldBankPage {
  meta: Record<string, unknown>;
  rows: Record<string, unknown>[];
}

export const worldBankActionHandlers: ProviderActionHandlers<
  "world_bank",
  ProviderRuntimeHandler<ProviderRequestContext>
> = {
  async search_indicators(input, context) {
    const words = requiredInputString(input.query, "query").toLowerCase().split(/\s+/);
    const { rows } = await requestPage(context, "/indicator", { source: mainSource, per_page: listPerPage });
    const indicators = rows.map(readIndicator);
    const contains = (text: string): boolean => words.every((word) => text.toLowerCase().includes(word));
    const startsWithQuery = ({ name }: { name: string }): boolean => name.toLowerCase().startsWith(words[0]!);
    const byName = indicators.filter(({ id, name }) => contains(`${id} ${name}`));
    const byDescription = indicators.filter(
      (indicator) => !byName.includes(indicator) && contains(`${indicator.name} ${indicator.description ?? ""}`),
    );
    const matches = [
      ...byName.filter(startsWithQuery),
      ...byName.filter((indicator) => !startsWithQuery(indicator)),
      ...byDescription,
    ];
    return { indicators: matches.slice(0, optionalInteger(input.limit) ?? 10), matchCount: matches.length };
  },

  async get_indicator_values(input, context) {
    const indicator = encodePathSegment(requiredInputString(input.indicator, "indicator"));
    const countries = optionalStringArray(input.countries)?.map(encodePathSegment).join(";") ?? "all";
    const { meta, rows } = await requestValues(context, `/country/${countries}/indicator/${indicator}`, input);
    return {
      values: rows.map((row) => {
        const country = recordOrEmpty(row.country);
        const shortCode = requiredResponseString(country.id, "World Bank country");
        return {
          countryCode: optionalString(row.countryiso3code) ?? incomeGroupCodes[shortCode] ?? shortCode,
          countryName: requiredResponseString(country.value, "World Bank country name"),
          date: requiredResponseString(row.date, "World Bank date"),
          value: optionalNumber(row.value) ?? null,
        };
      }),
      page: optionalInteger(meta.page) ?? 1,
      pageCount: optionalInteger(meta.pages) ?? 1,
      totalCount: optionalInteger(meta.total) ?? 0,
      lastUpdated: optionalStringOrNull(meta.lastupdated),
    };
  },

  async search_countries(input, context) {
    const query = optionalString(input.query)?.toLowerCase();
    const type = optionalString(input.type);
    const { rows } = await requestPage(context, "/country", { per_page: listPerPage });
    const countries = rows.map(readCountry).filter((country) => type === undefined || country.type === type);
    if (query === undefined) {
      return { countries };
    }
    const hasCode = ({ code, shortCode }: { code: string; shortCode: string | null }): boolean =>
      code.toLowerCase() === query || shortCode?.toLowerCase() === query;
    return {
      countries: [
        ...countries.filter(hasCode),
        ...countries.filter((country) => !hasCode(country) && country.name.toLowerCase().includes(query)),
      ],
    };
  },
};

async function requestValues(
  context: ProviderRequestContext,
  path: string,
  input: Record<string, unknown>,
): Promise<WorldBankPage> {
  const paging = { page: String(optionalInteger(input.page) ?? 1), per_page: valuesPerPage };
  if (input.startYear === undefined && input.endYear === undefined) {
    return requestPage(context, path, { mrnev: String(optionalInteger(input.latest) ?? 1), ...paging });
  }

  const start = optionalInteger(input.startYear) ?? firstYear;
  const end = optionalInteger(input.endYear) ?? lastYear;
  if (start > end) {
    throw providerInputError("startYear must not be after endYear");
  }
  let page = await requestPage(context, path, { date: `${start}:${end}`, ...paging });
  // Years do not limit an indicator that only has quarters or months.
  const unit = /^\d{4}([MQ])/.exec(firstDate(page))?.[1];
  if (unit) {
    const date = unit === "Q" ? `${start}Q1:${end}Q4` : `${start}M01:${end}M12`;
    page = await requestPage(context, path, { date, ...paging });
  }
  // Without any value in the period the API returns all the others.
  const year = Number.parseInt(firstDate(page), 10);
  return year < start || year > end ? { meta: { ...page.meta, page: 1, pages: 1, total: 0 }, rows: [] } : page;
}

function firstDate({ rows }: WorldBankPage): string {
  return optionalString(rows[0]?.date) ?? "";
}

function readIndicator(row: Record<string, unknown>): {
  id: string;
  name: string;
  description: string | null;
  source: string | null;
  topics: string[];
} {
  return {
    id: requiredResponseString(row.id, "World Bank indicator"),
    name: requiredResponseString(row.name, "World Bank indicator name"),
    description: optionalStringOrNull(row.sourceNote),
    source: optionalStringOrNull(row.sourceOrganization),
    topics: looseArray(row.topics).flatMap((topic) => optionalString(recordOrEmpty(topic).value) ?? []),
  };
}

function readCountry(row: Record<string, unknown>): {
  code: string;
  shortCode: string | null;
  name: string;
  type: "country" | "group";
  region: string | null;
  incomeLevel: string | null;
  capitalCity: string | null;
} {
  const region = optionalStringOrNull(recordOrEmpty(row.region).value);
  const isGroup = region === "Aggregates";
  return {
    code: requiredResponseString(row.id, "World Bank country"),
    shortCode: optionalStringOrNull(row.iso2Code),
    name: requiredResponseString(row.name, "World Bank country name"),
    type: isGroup ? "group" : "country",
    region: isGroup ? null : region,
    incomeLevel: isGroup ? null : optionalStringOrNull(recordOrEmpty(row.incomeLevel).value),
    capitalCity: optionalStringOrNull(row.capitalCity),
  };
}

/** Every answer is an array with the page details and the rows. Errors come with status 200 and a message. */
async function requestPage(
  context: ProviderRequestContext,
  path: string,
  query: Record<string, string | undefined>,
): Promise<WorldBankPage> {
  const url = new URL(`${worldBankUrl}${path}`);
  setSearchParams(url, { format: "json", ...query });
  return runProviderRequest({ label: "World Bank", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(url, {
      headers: { "accept": "application/json", "user-agent": providerUserAgent },
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "World Bank returned invalid JSON",
      invalidJsonFallback: response.ok ? undefined : (text) => text.trim(),
    });
    const [meta, rows] = looseArray(payload);
    const error = optionalString(recordOrEmpty(looseArray(recordOrEmpty(meta).message)[0]).value);
    if (error || !response.ok) {
      throw new ProviderRequestError(
        response.ok ? 400 : response.status,
        error ?? `World Bank request failed with status ${response.status}`,
        payload,
      );
    }
    if (optionalInteger(recordOrEmpty(meta).total) === undefined) {
      throw providerResponseError("World Bank did not return a page of results");
    }
    return { meta: recordOrEmpty(meta), rows: looseArray(rows).map(recordOrEmpty) };
  });
}
