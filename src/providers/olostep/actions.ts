import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "olostep";

const countries = [
  "US",
  "GB",
  "CA",
  "IN",
  "AU",
  "JP",
  "IT",
  "MX",
  "ID",
  "UA",
  "RU",
  "MY",
  "PH",
  "SG",
  "KR",
  "TW",
  "TH",
  "RANDOM",
];

const textList = (description: string, item: string): JsonSchema =>
  s.array(description, s.nonEmptyString(item), { minItems: 1 });

const search = defineProviderAction(service, {
  name: "search",
  operationType: "read",
  description: "Search the web with Olostep and return ranked pages with descriptions and publication dates.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      query: s.nonEmptyString("The search query."),
      limit: s.integer("Maximum number of results; defaults to 12.", { minimum: 1, maximum: 25 }),
      include_domains: textList("Only return results from these domains.", "A domain name such as example.com."),
      exclude_domains: textList("Exclude results from these domains.", "A domain name such as example.com."),
    },
    ["query"],
    "Web search parameters.",
  ),
  outputSchema: s.looseRequiredObject("Search results returned by Olostep.", {
    query: s.string("The searched query."),
    results: s.array(
      "Ranked web results.",
      s.looseRequiredObject("One search result.", {
        url: s.string("Page URL."),
        title: s.string("Page title."),
        description: s.string("Relevant page excerpt; can be several thousand characters long."),
        published_at: s.nullableString("Publication date, when Olostep can determine it."),
      }),
    ),
  }),
});

const scrape = defineProviderAction(service, {
  name: "scrape",
  operationType: "read",
  description: "Read one webpage with Olostep, including pages rendered with JavaScript, as Markdown, text, or HTML.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      url: s.url("The webpage URL to read."),
      format: s.stringEnum("Content format; defaults to markdown.", ["markdown", "text", "html"]),
      wait_before_scraping: s.integer("Extra milliseconds to wait for the page to load before reading it.", {
        minimum: 0,
      }),
      country: s.stringEnum("Country to load the page from, or RANDOM for any of them.", countries),
    },
    ["url"],
    "Webpage reading parameters.",
  ),
  outputSchema: s.looseRequiredObject("The webpage read by Olostep.", {
    id: s.string("Olostep scrape ID."),
    url: s.string("Requested URL."),
    content: s.string("Page content in the requested format; empty when size_exceeded is true."),
    content_url: s.nullableString("Temporary download URL of the same content, when Olostep provides one."),
    size_exceeded: s.boolean("Whether the content was too large to return inline; read it from content_url instead."),
  }),
});

export const olostepActions: ActionDefinition[] = [search, scrape];
