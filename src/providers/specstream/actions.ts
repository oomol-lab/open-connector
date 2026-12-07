import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "specstream";

const domainList = (description: string, item: string): JsonSchema =>
  s.array(description, s.nonEmptyString(item), { minItems: 1, maxItems: 20 });

const search = defineProviderAction(service, {
  name: "search",
  operationType: "read",
  description: "Search the web with SpecStream and return ranked sources with snippets and publication dates.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      query: s.nonEmptyString("The search query.", { maxLength: 2000 }),
      max_results: s.integer("Maximum number of results; defaults to 10.", { minimum: 1, maximum: 100 }),
      speed: s.stringEnum(
        "Search speed: fast for quick, lower-cost results (default), or default for broader retrieval.",
        ["fast", "default"],
      ),
      include_domains: domainList("Only return results from these domains.", "A domain name to include."),
      exclude_domains: domainList("Exclude results from these domains.", "A domain name to exclude."),
      country: s.string("Two-letter country code used to localize results, such as us or de.", {
        minLength: 2,
        maxLength: 2,
      }),
      language: s.string("Two-letter language code for results, such as en or fr.", { minLength: 2, maxLength: 2 }),
      news: s.boolean("Search recent news instead of the general web."),
    },
    ["query"],
    "Web search parameters.",
  ),
  outputSchema: s.looseRequiredObject("Search results returned by SpecStream.", {
    query: s.string("The searched query."),
    results: s.array(
      "Ranked web results.",
      s.object(
        "One search result.",
        {
          url: s.string("Page URL."),
          title: s.string("Page title."),
          snippet: s.string("Relevant page excerpt."),
          published: s.nullableString("Publication date, when SpecStream can determine it."),
        },
        { additionalProperties: true },
      ),
    ),
  }),
});

const extract = defineProviderAction(service, {
  name: "extract",
  operationType: "read",
  description: "Read the content of up to 20 webpages with SpecStream as Markdown, plain text, or HTML.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      urls: s.array("Webpage URLs to read.", s.url("A webpage URL."), { minItems: 1, maxItems: 20 }),
      format: s.stringEnum("Content format; defaults to markdown.", ["markdown", "text", "html"]),
    },
    ["urls"],
    "Webpage extraction parameters.",
  ),
  outputSchema: s.looseRequiredObject("Extracted webpages returned by SpecStream.", {
    results: s.array(
      "Pages that were read successfully.",
      s.object(
        "One extracted page.",
        {
          url: s.string("Requested URL."),
          final_url: s.string("URL after redirects."),
          title: s.string("Page title."),
          text: s.string("Page content in the requested format."),
          text_truncated: s.nullable(s.boolean("Whether the page content was truncated; null when not reported.")),
          published: s.nullableString("Publication date, when SpecStream can determine it."),
        },
        { additionalProperties: true },
      ),
    ),
    failed_results: s.array(
      "Pages that could not be read.",
      s.object(
        "One page that could not be read.",
        {
          url: s.string("Requested URL."),
          status: s.string(
            "SpecStream status, such as blocked, not_found, empty, unsupported, invalid_url, or failed.",
          ),
          reason: s.string("Why the page could not be read."),
        },
        { additionalProperties: true },
      ),
    ),
  }),
});

export const specstreamActions: ActionDefinition[] = [search, extract];
