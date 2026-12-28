import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "sec_edgar";

const cikSchema = s.string(
  "The CIK, the number the SEC gives each filer, such as 320193 for Apple. Leading zeros are fine. Use search_companies to find it.",
  { pattern: "^[0-9]{1,10}$" },
);
const taxonomySchema = s.string(
  "The reporting standard the tag belongs to, as returned by list_company_concepts. US companies use us-gaap, most foreign companies ifrs-full and general company data is in dei. Defaults to us-gaap.",
  { pattern: "^[a-z][a-z0-9-]*$" },
);
const tagSchema = s.string("The XBRL tag of the figure, such as NetIncomeLoss, Assets or EarningsPerShareDiluted.", {
  pattern: "^[A-Za-z][A-Za-z0-9]*$",
});
const matchCountSchema = s.integer("How many entries matched before the limit was applied.");

const outputCikSchema = s.string("The CIK without leading zeros.");
const accessionNumberSchema = s.string("The accession number, which identifies the filing.");
const labelSchema = s.nullableString("The readable name of the figure.");
const descriptionSchema = s.nullableString("What the figure covers, as defined by the reporting standard.");
const startSchema = s.nullableString("The first day of the period, or null for a figure at one point in time.");
const endSchema = s.string("The last day of the period, or the day of a figure at one point in time.");

const addressSchema = s.nullable(
  s.requiredObject("A company address.", {
    street1: s.nullableString("The first address line."),
    street2: s.nullableString("The second address line."),
    city: s.nullableString("The city."),
    stateOrCountry: s.nullableString("The SEC code of the state or country."),
    zipCode: s.nullableString("The postal code."),
  }),
);

export const secEdgarActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_companies",
    operationType: "read",
    description:
      "Find listed companies by ticker symbol or by a part of their name. Returns the CIK that the other SEC EDGAR actions need.",
    inputSchema: s.object(
      "The company to look for.",
      {
        query: s.nonEmptyString("A ticker symbol such as AAPL or BRK.B, or a part of the company name."),
        limit: s.integer("The most companies to return. Defaults to 10.", { minimum: 1, maximum: 100 }),
      },
      { optional: ["limit"] },
    ),
    outputSchema: s.requiredObject("The matching companies, with an exact ticker match first.", {
      companies: s.array(
        "The matching companies. A company with several share classes has one entry for each ticker.",
        s.requiredObject("One listed company.", {
          cik: outputCikSchema,
          name: s.string("The company name."),
          ticker: s.string("The ticker symbol."),
          exchange: s.nullableString("The exchange, such as Nasdaq, NYSE or OTC."),
        }),
      ),
      matchCount: matchCountSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_company",
    operationType: "read",
    description:
      "Get the SEC profile of a company or other filer, with its industry, tickers, fiscal year end, addresses and former names.",
    inputSchema: s.requiredObject("The company to read.", { cik: cikSchema }),
    outputSchema: s.requiredObject("The company profile.", {
      company: s.requiredObject("The company profile.", {
        cik: outputCikSchema,
        name: s.string("The current name."),
        entityType: s.nullableString("The kind of filer, such as operating or investment."),
        listings: s.array(
          "The ticker symbols of the company.",
          s.requiredObject("One ticker symbol.", {
            ticker: s.string("The ticker symbol."),
            exchange: s.nullableString("The exchange it trades on."),
          }),
        ),
        industryCode: s.nullableString("The SIC industry code."),
        industry: s.nullableString("The SIC industry name."),
        filerCategory: s.nullableString("The size category of the filer, such as Large accelerated filer."),
        fiscalYearEnd: s.nullableString("The month and day the fiscal year ends, such as 09-25."),
        stateOfIncorporation: s.nullableString("The SEC code of the state or country of incorporation."),
        ein: s.nullableString("The employer identification number."),
        phone: s.nullableString("The phone number."),
        website: s.nullableString("The website given to the SEC."),
        businessAddress: addressSchema,
        mailingAddress: addressSchema,
        formerNames: s.array(
          "The names used before the current one.",
          s.requiredObject("One former name.", {
            name: s.string("The former name."),
            from: s.nullableString("When the name was first used in a filing."),
            to: s.nullableString("When the name was last used in a filing."),
          }),
        ),
      }),
    }),
  }),
  defineProviderAction(service, {
    name: "list_filings",
    operationType: "read",
    description:
      "List the filings of a company, newest first, with links to the documents. Can be filtered by form type, such as 10-K, 10-Q or 8-K, and by filing date.",
    inputSchema: s.object(
      "The company and optional filters.",
      {
        cik: cikSchema,
        forms: s.stringArray(
          "Only return these form types, such as 10-K. Amendments are a type of their own, such as 10-K/A.",
          { minItems: 1 },
        ),
        filedFrom: s.date("Only return filings from this date on, in YYYY-MM-DD format."),
        filedTo: s.date("Only return filings up to this date, in YYYY-MM-DD format."),
        limit: s.integer("The most filings to return. Defaults to 20.", { minimum: 1, maximum: 1000 }),
        olderFile: s.string(
          "Read an older part of the history. Use a name from olderFiles in the first response for this company.",
          { pattern: "^CIK[0-9]{10}-submissions-[0-9]+\\.json$" },
        ),
      },
      { optional: ["forms", "filedFrom", "filedTo", "limit", "olderFile"] },
    ),
    outputSchema: s.requiredObject("The matching filings.", {
      cik: outputCikSchema,
      filings: s.array(
        "The matching filings, newest first.",
        s.requiredObject("One filing.", {
          accessionNumber: accessionNumberSchema,
          form: s.string("The form type."),
          filingDate: s.string("The day it was filed."),
          reportDate: s.nullableString("The last day of the period it covers or the day of the event."),
          acceptedAt: s.nullableString("When the SEC accepted it."),
          items: s.stringArray(
            "The item numbers of an 8-K, such as 2.02 for results of operations. A few other forms list details of their own here.",
          ),
          description: s.nullableString("The description of the main document."),
          documentUrl: s.nullableString("The link to the main document."),
          indexUrl: s.string("The link to the page with all documents of the filing."),
        }),
      ),
      matchCount: matchCountSchema,
      olderFiles: s.array(
        "The older parts of the history that these filings leave out. The SEC keeps at least one year or 1,000 filings in the first part.",
        s.requiredObject("One older part.", {
          name: s.string("The name to pass as olderFile."),
          filingCount: s.integer("How many filings it holds."),
          filedFrom: s.string("The date of its oldest filing."),
          filedTo: s.string("The date of its newest filing."),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_company_concepts",
    operationType: "read",
    description:
      "List the figures a company has reported, such as revenue, debt or shares outstanding, with the XBRL tags needed to read them. Tags in current use come first.",
    inputSchema: s.object(
      "The company and an optional search text.",
      {
        cik: cikSchema,
        query: s.nonEmptyString("Only return figures with this text in the tag or label, such as revenue."),
        limit: s.integer("The most figures to return. Defaults to 50.", { minimum: 1, maximum: 1000 }),
      },
      { optional: ["query", "limit"] },
    ),
    outputSchema: s.requiredObject("The figures the company has reported.", {
      cik: outputCikSchema,
      companyName: s.string("The company name."),
      concepts: s.array(
        "The figures, starting with those reported for the latest date.",
        s.requiredObject("One figure.", {
          taxonomy: s.string("The reporting standard, such as us-gaap."),
          tag: s.string("The XBRL tag."),
          label: labelSchema,
          units: s.stringArray("The units it was reported in, such as USD or USD/shares."),
          factCount: s.integer("How many values were reported."),
          latestEnd: s.string("The latest date with a reported value."),
        }),
      ),
      matchCount: matchCountSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_company_concept",
    operationType: "read",
    description:
      "Get every value a company has reported for one figure, such as net income, newest first. Use list_company_concepts to find the tag.",
    inputSchema: s.object(
      "The company and the figure.",
      {
        cik: cikSchema,
        taxonomy: taxonomySchema,
        tag: tagSchema,
        unit: s.nonEmptyString("Only return values in this unit, such as USD or USD/shares."),
        onePerPeriod: s.boolean(
          "Return one value for each calendar year or quarter. This leaves out values repeated in later filings and other periods such as nine month totals.",
        ),
        limit: s.integer("The most values to return. Defaults to 100.", { minimum: 1, maximum: 1000 }),
      },
      { optional: ["taxonomy", "unit", "onePerPeriod", "limit"] },
    ),
    outputSchema: s.requiredObject("The reported values.", {
      cik: outputCikSchema,
      companyName: s.string("The company name."),
      label: labelSchema,
      description: descriptionSchema,
      facts: s.array(
        "The values, newest first.",
        s.requiredObject("One reported value.", {
          value: s.number("The value."),
          unit: s.string("The unit of the value."),
          start: startSchema,
          end: endSchema,
          fiscalYear: s.nullableInteger("The fiscal year of the filing."),
          fiscalPeriod: s.nullableString("The fiscal period of the filing, such as Q1 or FY."),
          form: s.nullableString("The form type of the filing."),
          filingDate: s.nullableString("The day the filing was made."),
          accessionNumber: accessionNumberSchema,
          frame: s.nullableString("The calendar period this value stands for, such as CY2025Q1, if it has one."),
        }),
      ),
      matchCount: matchCountSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_frame",
    operationType: "read",
    description:
      "Compare one figure across all companies for one calendar period, such as total assets at the end of a quarter, sorted by value.",
    inputSchema: s.object(
      "The figure and the period.",
      {
        taxonomy: taxonomySchema,
        tag: tagSchema,
        unit: s.nonEmptyString("The unit, such as USD, shares or USD/shares. Defaults to USD."),
        period: s.string(
          "CY2024 for a year, CY2024Q1 for a quarter or CY2024Q1I for a figure at one point in time, such as those on a balance sheet.",
          { pattern: "^CY[0-9]{4}(Q[1-4]I?)?$" },
        ),
        order: s.stringEnum("Which values come first. Defaults to largest.", ["largest", "smallest"]),
        limit: s.integer("The most companies to return. Defaults to 50.", { minimum: 1, maximum: 1000 }),
      },
      { optional: ["taxonomy", "unit", "order", "limit"] },
    ),
    outputSchema: s.requiredObject("The value of each company.", {
      label: labelSchema,
      description: descriptionSchema,
      companies: s.array(
        "The companies in the chosen order.",
        s.requiredObject("The value of one company.", {
          cik: outputCikSchema,
          companyName: s.string("The company name."),
          location: s.nullableString("The country and state, such as US-CA."),
          value: s.number("The value."),
          start: startSchema,
          end: endSchema,
          accessionNumber: accessionNumberSchema,
        }),
      ),
      matchCount: matchCountSchema,
    }),
  }),
];
