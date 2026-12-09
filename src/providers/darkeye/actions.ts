import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "darkeye";

const recordFields = ["name", "phone", "email", "username", "id", "country", "domain", "password"];
const stealerFields = [
  ...recordFields,
  "wallets",
  "steamid",
  "steamuser",
  "teleid",
  "teleuser",
  "telephone",
  "telelink",
  "vpn",
  "ftp",
  "hwid",
];
const breachHouseCategories = ["ransomware", "breaches", "leads", "stealers"];

const productSchema = s.stringEnum("DarkEye product that returned the record.", ["HaveIBeenRansom", "Breach House"]);
const categorySchema = s.stringEnum(
  "Kind of record: ransomware leak site listing, data breach, leaked lead list, stealer log, or combined when HaveIBeenRansom searched every dataset at once.",
  ["ransomware", "breach", "leads", "stealer", "combined"],
);

const listingSchema = s.object("One listing returned by a DarkEye product.", {
  product: productSchema,
  category: categorySchema,
  id: s.nullableString("Record identifier in the product that returned it."),
  title: s.nullableString("Listing title, such as the victim or breach name."),
  website: s.nullableString("Website of the affected organization, when reported."),
  group: s.nullableString("Group or source that published the listing, when reported."),
  country: s.nullableString("Country code of the listing, when reported."),
  discovered: s.nullableString("When the listing was discovered, as reported by the product."),
  indexed: s.nullableString("When HaveIBeenRansom indexed the data, when reported."),
  postUrl: s.nullableString("Original post URL, null when the product withholds it for the plan."),
  identitiesFound: s.nullableInteger("Number of identities found in the source, reported by HaveIBeenRansom."),
});

const keyedItemSchema = s.object("One record returned by a DarkEye product, kept as the product sent it.", {
  product: productSchema,
  category: categorySchema,
  record: s.unknownObject("Record as returned by the product."),
});

const fieldsSchema = (allowed: string[]): JsonSchema =>
  s.array(s.stringEnum("Field to match.", allowed), {
    description: "Fields to match. Several fields widen the search.",
    minItems: 1,
  });

const cursorOutput = {
  hasNextPage: s.boolean("Whether another page is available."),
  searchAfter: s.nullableString("Cursor to pass as searchAfter for the next page, exactly as returned."),
  totalHits: s.nullableInteger("Total matches reported by the product."),
};

const cursorInput = {
  searchAfter: s.nonEmptyString("Cursor from a previous response, passed back unchanged."),
  sort: s.stringEnum("Order by date. Needs a HaveIBeenRansom Professional plan or above.", ["date_desc", "date_asc"]),
};

export const darkeyeActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_exposure",
    operationType: "read",
    description:
      "Search an email address or a domain across DarkEye products. HaveIBeenRansom is searched for ransomware and breach listings and Breach House for ransomware, breach, lead and stealer listings. Only products with a configured API key are queried, and every record says which product and category it came from.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        query: s.nonEmptyString("Email address or domain to search, such as alice@example.com or example.com."),
        maxPages: s.integer("HaveIBeenRansom pages to read per dataset, 20 listings each. Defaults to 1.", {
          minimum: 1,
          maximum: 5,
        }),
        limit: s.integer("Breach House results per category. Defaults to 25.", { minimum: 1, maximum: 200 }),
      },
      ["query"],
      "Email address or domain to search in DarkEye.",
    ),
    outputSchema: s.actionOutput(
      {
        query: s.string("Normalized query that was searched."),
        queryType: s.stringEnum("Whether the query is an email address or a domain.", ["email", "domain"]),
        records: s.array(listingSchema, { description: "Listings from every product that answered." }),
        products: s.array(
          s.object("Lookup status of one DarkEye product.", {
            product: productSchema,
            status: s.stringEnum(
              "ok when it answered, skipped when it has no API key, failed when the lookup failed.",
              ["ok", "skipped", "failed"],
            ),
            truncated: s.boolean("Whether the product had more matches than were returned."),
            error: s.nullableString("Why the lookup failed."),
          }),
          { description: "Lookup status of each DarkEye product." },
        ),
      },
      "DarkEye exposure listings for the query.",
    ),
  }),
  defineProviderAction(service, {
    name: "hibr_search_metadata",
    operationType: "read",
    description:
      "Search HaveIBeenRansom listing metadata (company, group, date, country) for a term, without the leaked records themselves. Results are paginated, 20 per page.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        fields: fieldsSchema(recordFields),
        term: s.nonEmptyString("Value to search, such as an email address or a domain."),
        dataset: s.stringEnum("Limit the search to one dataset. Omit it to search every dataset.", [
          "ransomware",
          "breach",
        ]),
        page: s.integer("Page number, starting at 1.", { minimum: 1 }),
      },
      ["fields", "term"],
      "HaveIBeenRansom metadata search.",
    ),
    outputSchema: s.actionOutput(
      {
        records: s.array(listingSchema, { description: "Listings on this page." }),
        currentPage: s.nullableInteger("Page returned."),
        totalPages: s.nullableInteger("Total pages."),
        totalSources: s.nullableInteger("Total matching sources."),
        hasNext: s.boolean("Whether another page is available."),
      },
      "HaveIBeenRansom metadata page.",
    ),
  }),
  defineProviderAction(service, {
    name: "hibr_search_records",
    operationType: "read",
    description:
      "Search the records of HaveIBeenRansom ransomware leaks and data breaches for a term. Needs a paid HaveIBeenRansom plan. Pages are walked with the searchAfter cursor.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        fields: fieldsSchema(recordFields),
        term: s.nonEmptyString("Value to search, such as an email address or a domain."),
        dataset: s.stringEnum(
          "all searches ransomware leaks, breaches and combolists, ransomware only ransomware leaks, breach only traditional breaches. Defaults to all.",
          ["all", "ransomware", "breach"],
        ),
        idSource: s.nonEmptyString("Restrict results to one breach source id."),
        ...cursorInput,
      },
      ["fields", "term"],
      "HaveIBeenRansom full record search.",
    ),
    outputSchema: s.actionOutput(
      {
        items: s.array(keyedItemSchema, { description: "Matching records." }),
        ...cursorOutput,
      },
      "HaveIBeenRansom records page.",
    ),
  }),
  defineProviderAction(service, {
    name: "hibr_search_stealers",
    operationType: "read",
    description:
      "Search HaveIBeenRansom stealer logs for a term. The mode in the response says how items are shaped: fragments (one credential each), documents (raw documents) or stealers (one infected machine each, for country searches). Needs a paid HaveIBeenRansom plan.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        fields: fieldsSchema(stealerFields),
        term: s.nonEmptyString("Value to search. A country search takes a 2-letter country code."),
        ...cursorInput,
      },
      ["fields", "term"],
      "HaveIBeenRansom stealer log search.",
    ),
    outputSchema: s.actionOutput(
      {
        mode: s.stringEnum("Shape of the items.", ["fragments", "documents", "stealers"]),
        items: s.array(keyedItemSchema, { description: "Matching stealer log entries." }),
        ...cursorOutput,
      },
      "HaveIBeenRansom stealer log page.",
    ),
  }),
  defineProviderAction(service, {
    name: "hibr_domain_overview",
    operationType: "read",
    description:
      "Summarize the exposure of a domain in HaveIBeenRansom: stealer log, breach and ransomware totals with top URLs and users. Tokens without the enterprise license receive a demo response, flagged by isDemo.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      { domain: s.nonEmptyString("Domain to profile, such as example.com.") },
      ["domain"],
      "Domain to profile.",
    ),
    outputSchema: s.actionOutput(
      {
        domain: s.nullableString("Domain that was profiled."),
        isDemo: s.boolean("Whether HaveIBeenRansom returned a demo response."),
        totalExposures: s.nullableInteger("Total exposures across stealer logs, breaches and ransomware."),
        exposures: s.unknownObject("Exposure breakdown as returned by HaveIBeenRansom."),
      },
      "HaveIBeenRansom domain overview.",
    ),
  }),
  defineProviderAction(service, {
    name: "breach_house_search",
    operationType: "read",
    description:
      "Search Breach House for ransomware victims, data breaches, leads and stealer logs that match a text, company or domain. Each record says which category it came from.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        query: s.nonEmptyString("Search text. It also matches an exact record id."),
        limit: s.integer("Results per category. Defaults to 25.", { minimum: 1, maximum: 200 }),
      },
      ["query"],
      "Breach House search.",
    ),
    outputSchema: s.actionOutput(
      {
        records: s.array(listingSchema, { description: "Listings from every category." }),
        totals: s.object("Total matches reported per category.", {
          ransomware: s.integer("Ransomware matches."),
          breaches: s.integer("Breach matches."),
          leads: s.integer("Lead matches."),
          stealers: s.integer("Stealer matches."),
        }),
      },
      "Breach House search results.",
    ),
  }),
  defineProviderAction(service, {
    name: "breach_house_get_record",
    operationType: "read",
    description:
      "Get one Breach House record by category and id. Ransomware victims accept the numeric id or the alphanumeric victim id.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        category: s.stringEnum("Record category.", breachHouseCategories),
        id: s.nonEmptyString("Record id."),
      },
      ["category", "id"],
      "Breach House record to read.",
    ),
    outputSchema: s.actionOutput(
      {
        item: keyedItemSchema,
      },
      "Breach House record.",
    ),
  }),
];
