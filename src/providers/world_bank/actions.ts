import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "world_bank";

const countryCodeSchema = s.string("The code of three letters, such as CAN for Canada or WLD for the world.");
const matchCountSchema = s.integer("How many entries matched before the limit was applied.");

export const worldBankActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_indicators",
    operationType: "read",
    description:
      "Find indicators by words in their name or description. Returns the IDs that get_indicator_values needs. Searches the World Development Indicators, the main collection with about 1,500 indicators.",
    inputSchema: s.object(
      "What to look for.",
      {
        query: s.nonEmptyString(
          "The words to look for, such as gdp per capita. An indicator has to contain all of them.",
        ),
        limit: s.integer("The most indicators to return. Defaults to 10.", { minimum: 1, maximum: 100 }),
      },
      { optional: ["limit"] },
    ),
    outputSchema: s.requiredObject("The matching indicators, with matches in the name first.", {
      indicators: s.array(
        "The matching indicators.",
        s.requiredObject("One indicator.", {
          id: s.string("The ID of the indicator, such as NY.GDP.PCAP.CD."),
          name: s.string("The name with the unit, such as GDP per capita (current US$)."),
          description: s.nullableString("What the indicator measures."),
          source: s.nullableString("The organization that collected the figures."),
          topics: s.array("The topics it belongs to.", s.string("A topic.")),
        }),
      ),
      matchCount: matchCountSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_indicator_values",
    operationType: "read",
    description:
      "Get the values of one indicator for some or all countries, such as SP.POP.TOTL for the population or NY.GDP.MKTP.CD for the GDP in US dollars.",
    inputSchema: s.object(
      "The indicator, the countries and the years.",
      {
        indicator: s.nonEmptyString("The ID of the indicator, as returned by search_indicators."),
        countries: s.array(
          "The countries or groups as codes of two or three letters, such as CAN, USA or WLD. Defaults to all of them.",
          s.string("A country code.", { pattern: "^[A-Za-z0-9]{2,3}$" }),
          { minItems: 1, maxItems: 60 },
        ),
        latest: s.integer(
          "How many of the newest values to return for each country. Defaults to 1 without years and can't be combined with them.",
          { minimum: 1, maximum: 100 },
        ),
        startYear: s.integer("The first year to return.", { minimum: 1900, maximum: 2200 }),
        endYear: s.integer("The last year to return.", { minimum: 1900, maximum: 2200 }),
        page: s.positiveInteger("The page of results, 1,000 values on each. Defaults to 1."),
      },
      {
        optional: ["countries", "latest", "startYear", "endYear", "page"],
        // With both the API ignores the years.
        allOf: [{ not: { required: ["latest", "startYear"] } }, { not: { required: ["latest", "endYear"] } }],
      },
    ),
    outputSchema: s.requiredObject("The values, newest first for each country.", {
      values: s.array(
        "The values on this page.",
        s.requiredObject("One value.", {
          countryCode: countryCodeSchema,
          countryName: s.string("The name of the country or group."),
          date: s.string("The year. Some indicators have quarters such as 2026Q2 or months such as 2026M11."),
          value: s.nullableNumber("The value, or null if there is none for this year."),
        }),
      ),
      page: s.integer("The page that was returned."),
      pageCount: s.integer("How many pages there are."),
      totalCount: s.integer("How many values there are in total."),
      lastUpdated: s.nullableString("The day the figures were last updated."),
    }),
  }),
  defineProviderAction(service, {
    name: "search_countries",
    operationType: "read",
    description:
      "Find the codes of countries and of groups such as the world, the European Union or all low income countries.",
    inputSchema: s.object(
      "The countries to look for.",
      {
        query: s.nonEmptyString("A part of the name or a code, such as Korea or EUU. Defaults to all of them."),
        type: s.stringEnum("Only countries or only groups. Defaults to both.", ["country", "group"]),
      },
      { optional: ["query", "type"] },
    ),
    outputSchema: s.requiredObject("The matching countries, with an exact match of a code first.", {
      countries: s.array(
        "The matching countries and groups.",
        s.requiredObject("One country or group.", {
          code: countryCodeSchema,
          shortCode: s.nullableString("The code of two letters, such as CA."),
          name: s.string("The name."),
          type: s.stringEnum("What the entry is.", ["country", "group"]),
          region: s.nullableString("The World Bank region of a country, such as North America."),
          incomeLevel: s.nullableString("The income level of a country, such as High income."),
          capitalCity: s.nullableString("The capital city of a country."),
        }),
      ),
    }),
  }),
];
