import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import {
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalIntegerOrNull,
  optionalRecord,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  recordOrEmpty,
  requiredNumber,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const secEdgarDataUrl = "https://data.sec.gov";
export const secEdgarSiteUrl = "https://www.sec.gov";

/**
 * All figures of a company come in one file that grows with every report. The largest measured in 2026-12 are
 * Citigroup at 8.94 MiB and MetLife at 8.90 MiB, which the default for Cloudflare Workers does not allow.
 */
const companyFactsMaxBytes = 16 * 1024 * 1024;

export interface SecEdgarContext extends ProviderRequestContext {
  userAgent: string;
}

export const secEdgarActionHandlers: ProviderActionHandlers<"sec_edgar", ProviderRuntimeHandler<SecEdgarContext>> = {
  async search_companies(input, context) {
    const query = requiredInputString(input.query, "query").toLowerCase();
    const payload = await requestJson(
      context,
      `${secEdgarSiteUrl}/files/company_tickers_exchange.json`,
      "SEC EDGAR did not return its list of companies",
    );
    const fields = looseArray(payload.fields);
    const column = (row: unknown, field: string): unknown => looseArray(row)[fields.indexOf(field)];
    const companies = looseArray(payload.data).flatMap((row) => {
      const name = optionalString(column(row, "name"));
      const ticker = optionalString(column(row, "ticker"));
      return name && ticker
        ? [{ cik: String(column(row, "cik")), name, ticker, exchange: optionalStringOrNull(column(row, "exchange")) }]
        : [];
    });
    if (companies.length === 0) {
      throw providerResponseError("SEC EDGAR returned an empty list of companies");
    }
    // The SEC writes share classes with a dash, so BRK.B is BRK-B here.
    const symbol = query.replaceAll(".", "-");
    const isTicker = (company: { ticker: string }): boolean => company.ticker.toLowerCase() === symbol;
    const matches = [
      ...companies.filter(isTicker),
      ...companies.filter((company) => !isTicker(company) && company.name.toLowerCase().includes(query)),
    ];
    return { companies: matches.slice(0, optionalInteger(input.limit) ?? 10), matchCount: matches.length };
  },

  async get_company(input, context) {
    const cik = readCik(input.cik);
    const payload = await requestSubmissions(context, cik, `CIK${cik.padStart(10, "0")}.json`);
    const exchanges = looseArray(payload.exchanges);
    const addresses = recordOrEmpty(payload.addresses);
    return {
      company: {
        cik,
        name: requiredResponseString(payload.name, "SEC EDGAR company name"),
        entityType: optionalStringOrNull(payload.entityType),
        listings: looseArray(payload.tickers).map((ticker, index) => ({
          ticker: requiredResponseString(ticker, "SEC EDGAR ticker"),
          exchange: optionalStringOrNull(exchanges[index]),
        })),
        industryCode: optionalStringOrNull(payload.sic),
        industry: optionalStringOrNull(payload.sicDescription),
        filerCategory: optionalStringOrNull(payload.category),
        fiscalYearEnd: optionalString(payload.fiscalYearEnd)?.replace(/^(\d{2})(\d{2})$/, "$1-$2") ?? null,
        stateOfIncorporation: optionalStringOrNull(payload.stateOfIncorporation),
        ein: optionalStringOrNull(payload.ein),
        phone: optionalStringOrNull(payload.phone),
        website: optionalStringOrNull(payload.website),
        businessAddress: readAddress(addresses.business),
        mailingAddress: readAddress(addresses.mailing),
        formerNames: looseArray(payload.formerNames).map((value) => {
          const former = requiredResponseRecord(value, "SEC EDGAR former name");
          return {
            name: requiredResponseString(former.name, "SEC EDGAR former name"),
            from: optionalStringOrNull(former.from),
            to: optionalStringOrNull(former.to),
          };
        }),
      },
    };
  },

  async list_filings(input, context) {
    const cik = readCik(input.cik);
    const companyFile = `CIK${cik.padStart(10, "0")}`;
    const olderFile = optionalString(input.olderFile);
    if (olderFile && !olderFile.startsWith(`${companyFile}-`)) {
      throw providerInputError("olderFile belongs to another company");
    }
    const payload = await requestSubmissions(context, cik, olderFile ?? `${companyFile}.json`);
    // The first part of the history sits next to the company profile, an older part is a file of its own.
    const history = olderFile ? undefined : requiredResponseRecord(payload.filings, "SEC EDGAR filings");
    const columns = history ? requiredResponseRecord(history.recent, "SEC EDGAR recent filings") : payload;
    const forms = optionalStringArray(input.forms)?.map((form) => form.toUpperCase());
    const filedFrom = optionalString(input.filedFrom);
    const filedTo = optionalString(input.filedTo);
    const matches = readFilings(columns, cik).filter(
      (filing) =>
        (!forms || forms.includes(filing.form.toUpperCase())) &&
        (!filedFrom || filing.filingDate >= filedFrom) &&
        (!filedTo || filing.filingDate <= filedTo),
    );
    return {
      cik,
      filings: matches.slice(0, optionalInteger(input.limit) ?? 20),
      matchCount: matches.length,
      olderFiles: looseArray(history?.files).map((value) => {
        const file = requiredResponseRecord(value, "SEC EDGAR older filings");
        return {
          name: requiredResponseString(file.name, "SEC EDGAR older filings name"),
          filingCount: requiredNumber(file.filingCount, "SEC EDGAR filingCount", providerResponseError),
          filedFrom: requiredResponseString(file.filingFrom, "SEC EDGAR filingFrom"),
          filedTo: requiredResponseString(file.filingTo, "SEC EDGAR filingTo"),
        };
      }),
    };
  },

  async list_company_concepts(input, context) {
    const cik = readCik(input.cik);
    const query = optionalString(input.query)?.toLowerCase();
    const payload = await requestJson(
      context,
      `${secEdgarDataUrl}/api/xbrl/companyfacts/CIK${cik.padStart(10, "0")}.json`,
      `SEC EDGAR has no financial data for CIK ${cik}`,
      companyFactsMaxBytes,
    );
    const matches = Object.entries(requiredResponseRecord(payload.facts, "SEC EDGAR facts"))
      .flatMap(([taxonomy, tags]) =>
        Object.entries(recordOrEmpty(tags)).map(([tag, value]) => {
          const concept = requiredResponseRecord(value, "SEC EDGAR concept");
          const facts = readFacts(concept.units);
          return {
            taxonomy,
            tag,
            label: optionalStringOrNull(concept.label),
            units: Object.keys(recordOrEmpty(concept.units)),
            factCount: facts.length,
            latestEnd: facts.reduce((latest, fact) => (fact.end > latest ? fact.end : latest), ""),
          };
        }),
      )
      .filter(
        (concept) =>
          !query ||
          concept.label?.toLowerCase().includes(query) ||
          concept.tag.toLowerCase().includes(query.replaceAll(" ", "")),
      )
      .sort((a, b) => compareText(b.latestEnd, a.latestEnd) || b.factCount - a.factCount);
    return {
      cik,
      companyName: requiredResponseString(payload.entityName, "SEC EDGAR entityName"),
      concepts: matches.slice(0, optionalInteger(input.limit) ?? 50),
      matchCount: matches.length,
    };
  },

  async get_company_concept(input, context) {
    const cik = readCik(input.cik);
    const taxonomy = optionalString(input.taxonomy) ?? "us-gaap";
    const tag = requiredInputString(input.tag, "tag");
    const unit = optionalString(input.unit);
    const payload = await requestJson(
      context,
      `${secEdgarDataUrl}/api/xbrl/companyconcept/CIK${cik.padStart(10, "0")}/${encodePathSegment(taxonomy)}/${encodePathSegment(tag)}.json`,
      `SEC EDGAR has no ${taxonomy} ${tag} values for CIK ${cik}. Use list_company_concepts to see what the company reports`,
    );
    const matches = readFacts(payload.units)
      .filter((fact) => (!unit || fact.unit === unit) && (!optionalBoolean(input.onePerPeriod) || fact.frame))
      .sort((a, b) => compareText(b.end, a.end) || compareText(b.filingDate ?? "", a.filingDate ?? ""));
    return {
      cik,
      companyName: requiredResponseString(payload.entityName, "SEC EDGAR entityName"),
      label: optionalStringOrNull(payload.label),
      description: optionalStringOrNull(payload.description),
      facts: matches.slice(0, optionalInteger(input.limit) ?? 100),
      matchCount: matches.length,
    };
  },

  async get_frame(input, context) {
    const taxonomy = optionalString(input.taxonomy) ?? "us-gaap";
    const tag = requiredInputString(input.tag, "tag");
    const unit = optionalString(input.unit) ?? "USD";
    const period = requiredInputString(input.period, "period");
    const payload = await requestJson(
      context,
      // Company figures name this unit USD/shares, frames name it USD-per-shares.
      `${secEdgarDataUrl}/api/xbrl/frames/${encodePathSegment(taxonomy)}/${encodePathSegment(tag)}/${encodePathSegment(unit.replace("/", "-per-"))}/${encodePathSegment(period)}.json`,
      `SEC EDGAR has no ${taxonomy} ${tag} values in ${unit} for ${period}. Balance sheet figures need a period that ends in I, such as CY2024Q4I`,
    );
    const direction = input.order === "smallest" ? 1 : -1;
    const companies = looseArray(payload.data)
      .map((value) => {
        const row = requiredResponseRecord(value, "SEC EDGAR frame row");
        return {
          cik: String(row.cik),
          companyName: requiredResponseString(row.entityName, "SEC EDGAR entityName"),
          location: optionalStringOrNull(row.loc),
          value: requiredNumber(row.val, "SEC EDGAR value", providerResponseError),
          start: optionalStringOrNull(row.start),
          end: requiredResponseString(row.end, "SEC EDGAR end date"),
          accessionNumber: requiredResponseString(row.accn, "SEC EDGAR accession number"),
        };
      })
      .sort((a, b) => direction * (a.value - b.value));
    return {
      label: optionalStringOrNull(payload.label),
      description: optionalStringOrNull(payload.description),
      companies: companies.slice(0, optionalInteger(input.limit) ?? 50),
      matchCount: companies.length,
    };
  },
};

/** Build the User-Agent the SEC asks for: who is using the tool and how to reach them. */
export function secEdgarUserAgent(values: Record<string, string>): string {
  const email = requiredInputString(values.email, "email");
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw providerInputError("email must be a valid email address");
  }
  const userAgent = `${requiredInputString(values.name, "name")} ${email}`;
  if (!/^[ -~]+$/.test(userAgent)) {
    throw providerInputError("name and email can only contain ASCII characters because they are sent in a header");
  }
  return userAgent;
}

export async function validateSecEdgarCredential(
  values: Record<string, string>,
  request: ProviderRequestContext,
): Promise<CredentialValidationResult> {
  const context = { ...request, userAgent: secEdgarUserAgent(values) };
  try {
    // One of the smallest files on the API, about 10 KB.
    await requestJson(
      context,
      `${secEdgarDataUrl}/api/xbrl/companyconcept/CIK0000320193/dei/EntityCommonStockSharesOutstanding.json`,
      "SEC EDGAR did not answer the test request",
    );
  } catch (error) {
    if (error instanceof ProviderRequestError && error.status === 403) {
      throw providerInputError(error.message);
    }
    throw error;
  }
  return {
    // The SEC has no accounts, so there is no account ID to report.
    profile: { displayName: values.name!.trim() },
    metadata: { apiBaseUrl: secEdgarDataUrl },
  };
}

function requestSubmissions(context: SecEdgarContext, cik: string, file: string): Promise<Record<string, unknown>> {
  return requestJson(context, `${secEdgarDataUrl}/submissions/${file}`, `SEC EDGAR has no filer with CIK ${cik}`);
}

async function requestJson(
  context: SecEdgarContext,
  url: string,
  notFoundMessage: string,
  maxBytes?: number,
): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: "SEC EDGAR" }, async (signal) => {
    const response = await context.fetcher(url, {
      headers: { "accept": "application/json", "user-agent": context.userAgent },
      signal,
    });
    if (!response.ok) {
      // Error bodies are web pages or storage XML, so the message comes from the status alone.
      throw new ProviderRequestError(
        response.status,
        response.status === 404
          ? notFoundMessage
          : response.status === 403
            ? "SEC EDGAR refused the request. Check the name and email of this connection and stay within 10 requests per second"
            : `SEC EDGAR request failed with status ${response.status}`,
        withRetryAfterSeconds(response),
      );
    }
    const payload = await readProviderJsonBody(response, {
      emptyBody: undefined,
      invalidJsonMessage: "SEC EDGAR returned invalid JSON",
      maxBytes,
    });
    return requiredResponseRecord(payload, "SEC EDGAR response");
  });
}

function readCik(value: unknown): string {
  return requiredInputString(value, "cik").replace(/^0+(?=\d)/, "");
}

function readAddress(value: unknown): Record<string, string | null> | null {
  const address = optionalRecord(value);
  return address
    ? {
        street1: optionalStringOrNull(address.street1),
        street2: optionalStringOrNull(address.street2),
        city: optionalStringOrNull(address.city),
        stateOrCountry: optionalStringOrNull(address.stateOrCountry),
        zipCode: optionalStringOrNull(address.zipCode),
      }
    : null;
}

interface SecEdgarFiling {
  accessionNumber: string;
  form: string;
  filingDate: string;
  reportDate: string | null;
  acceptedAt: string | null;
  items: string[];
  description: string | null;
  documentUrl: string | null;
  indexUrl: string;
}

/** Turn the column arrays of the submissions API into one object per filing. */
function readFilings(columns: Record<string, unknown>, cik: string): SecEdgarFiling[] {
  const column = (name: string): unknown[] => looseArray(columns[name]);
  const forms = column("form");
  const filingDates = column("filingDate");
  const reportDates = column("reportDate");
  const acceptedTimes = column("acceptanceDateTime");
  const items = column("items");
  const documents = column("primaryDocument");
  const descriptions = column("primaryDocDescription");
  return column("accessionNumber").map((value, index) => {
    const accessionNumber = requiredResponseString(value, "SEC EDGAR accession number");
    const folder = `${secEdgarSiteUrl}/Archives/edgar/data/${cik}/${accessionNumber.replaceAll("-", "")}`;
    const document = optionalString(documents[index]);
    return {
      accessionNumber,
      form: requiredResponseString(forms[index], "SEC EDGAR form"),
      filingDate: requiredResponseString(filingDates[index], "SEC EDGAR filing date"),
      reportDate: optionalStringOrNull(reportDates[index]),
      acceptedAt: optionalStringOrNull(acceptedTimes[index]),
      items: optionalString(items[index])?.split(",").filter(Boolean) ?? [],
      description: optionalStringOrNull(descriptions[index]),
      documentUrl: document ? `${folder}/${document}` : null,
      indexUrl: `${folder}/${accessionNumber}-index.htm`,
    };
  });
}

interface SecEdgarFact {
  value: number;
  unit: string;
  start: string | null;
  end: string;
  fiscalYear: number | null;
  fiscalPeriod: string | null;
  form: string | null;
  filingDate: string | null;
  accessionNumber: string;
  frame: string | null;
}

/** Flatten the values of one figure, which the SEC groups by unit. */
function readFacts(units: unknown): SecEdgarFact[] {
  return Object.entries(requiredResponseRecord(units, "SEC EDGAR units")).flatMap(([unit, facts]) =>
    looseArray(facts).map((value) => {
      const fact = requiredResponseRecord(value, "SEC EDGAR value");
      return {
        value: requiredNumber(fact.val, "SEC EDGAR value", providerResponseError),
        unit,
        start: optionalStringOrNull(fact.start),
        end: requiredResponseString(fact.end, "SEC EDGAR end date"),
        fiscalYear: optionalIntegerOrNull(fact.fy),
        fiscalPeriod: optionalStringOrNull(fact.fp),
        form: optionalStringOrNull(fact.form),
        filingDate: optionalStringOrNull(fact.filed),
        accessionNumber: requiredResponseString(fact.accn, "SEC EDGAR accession number"),
        frame: optionalStringOrNull(fact.frame),
      };
    }),
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
