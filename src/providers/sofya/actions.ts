import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "sofya";

const topic = s.stringEnum("Search general web pages (default) or news articles with publication dates.", [
  "general",
  "news",
]);
const freshness = s.nonEmptyString(
  "Only return results from this period: day, week, month, year, or a date range written as YYYY-MM-DD:YYYY-MM-DD.",
  { pattern: "^(day|week|month|year|\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2})$" },
);
const domainList = (description: string): JsonSchema =>
  s.array(description, s.nonEmptyString("A bare hostname such as github.com, without a scheme or path."), {
    maxItems: 10,
  });
const creditsUsed = s.integer("Credits charged for this request.");
const creditsRemaining = s.integer("Credits left on the account after this request.");

const search = defineProviderAction(service, {
  name: "search",
  operationType: "read",
  description:
    "Search the web with Sofya and return ranked results with a snippet of each page, optionally with the page text and a written answer.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      query: s.nonEmptyString("The search query.", { maxLength: 2048 }),
      search_depth: s.stringEnum(
        "snippets (default) returns the passages of each result page that match the query; basic also returns the page text and costs more.",
        ["snippets", "basic"],
      ),
      max_results: s.integer("Maximum number of results; defaults to 10.", { minimum: 1, maximum: 20 }),
      include_answer: s.boolean("Also write an answer to the query from the results. Costs extra credits."),
      include_domains: domainList("Only return results from these domains."),
      exclude_domains: domainList("Exclude results from these domains."),
      topic,
      freshness,
    },
    ["query"],
    "Web search parameters.",
  ),
  outputSchema: s.looseRequiredObject("Search results returned by Sofya.", {
    query: s.string("The query that was run, including any site: operators added from the domain filters."),
    answer: s.nullableString("The written answer when include_answer is set, otherwise null."),
    results: s.array(
      "Ranked web results.",
      s.looseRequiredObject(
        "One search result.",
        {
          title: s.string("Page title."),
          url: s.string("Page URL."),
          content: s.string("Page text when fetched is true, otherwise the result snippet."),
          description: s.nullableString("The result snippet."),
          fetched: s.boolean("Whether content holds the page text rather than the snippet."),
          content_fetched_at: s.nullableString(
            "When the page text in content was read, in UTC. Null when content is the snippet or the time is unknown.",
          ),
          published_date: s.nullableString("Publication date as YYYY-MM-DD, when known."),
          sublinks: s.array(
            "Links listed under the result, when it has any.",
            s.looseObject("One link under a result.", {
              title: s.nullableString("Link title."),
              description: s.nullableString("Link description."),
              url: s.nullableString("Link URL."),
            }),
          ),
          table: s.unknownObject("Structured facts shown with the result, when it has any."),
        },
        { optional: ["content_fetched_at", "sublinks", "table"] },
      ),
    ),
    search_depth: s.string("The search depth that was used."),
    topic: s.string("The topic that was searched."),
    elapsed_ms: s.nullableNumber("Time the search took in milliseconds."),
    credits_used: creditsUsed,
    credits_remaining: creditsRemaining,
    altered_query: s.nullableString("The spelling-corrected query, when a correction was applied."),
    relaxed_query: s.nullableString(
      "Set when the query matched nothing and was retried once without its site: operator or quotes; the results answer this looser query.",
    ),
  }),
});

const fetchPages = defineProviderAction(service, {
  name: "fetch",
  operationType: "read",
  description:
    "Read up to 10 URLs with Sofya and return each as clean Markdown. Works for webpages and documents such as PDF, Word, Excel and PowerPoint files.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      urls: s.array("URLs to read.", s.url("A webpage or document URL."), { minItems: 1, maxItems: 10 }),
      include_raw_html: s.boolean("Also return the raw HTML source of each page; defaults to false."),
    },
    ["urls"],
    "Page fetch parameters.",
  ),
  outputSchema: s.looseRequiredObject("Fetched pages returned by Sofya.", {
    results: s.array(
      "One entry per requested URL, including the ones that failed.",
      s.looseRequiredObject("One fetched page.", {
        title: s.string("Page title."),
        url: s.string("Requested URL."),
        content: s.string("Page content as Markdown. Empty when the fetch failed."),
        raw_html: s.nullableString("Raw HTML source when include_raw_html is set and the source is HTML."),
        published_time: s.nullableString("Publication time of the page, when known."),
        success: s.boolean("Whether the page was read. Failed URLs are not charged."),
        error: s.nullableString("Why the page could not be read, as a sentence, when success is false."),
        reason: s.nullableString(
          "Stable code for a failed read, such as http_4xx, blocked_by_robots or timeout. Branch on this rather than on error.",
        ),
        status: s.nullableInteger("HTTP status the site answered with, when there was one."),
        robots: s.nullableString("What robots.txt said for this URL: allowed, disallowed or unreachable."),
        low_content: s.boolean(
          "True when under 300 characters of readable text came back; the page may need JavaScript, sit behind a login, or be image-only.",
        ),
        notice: s.nullableString("Explains a low_content result."),
      }),
    ),
    credits_used: creditsUsed,
    credits_remaining: creditsRemaining,
  }),
});

const extract = defineProviderAction(service, {
  name: "extract",
  operationType: "read",
  description:
    "Read one URL with Sofya and answer a prompt about it, such as a price, a specification or a summary of one section. Returns the answer as text.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      url: s.url("The webpage or document URL to read."),
      prompt: s.nonEmptyString("What to extract from the page, such as: list all pricing tiers with features.", {
        maxLength: 4096,
      }),
    },
    ["url", "prompt"],
    "Extraction parameters.",
  ),
  outputSchema: s.looseRequiredObject("Extraction result returned by Sofya.", {
    content: s.string("The answer to the prompt. Empty when usage.low_content is true."),
    url: s.string("The URL that was read."),
    credits_used: creditsUsed,
    credits_remaining: creditsRemaining,
    usage: s.looseRequiredObject("Usage details for the extraction.", {
      input_tokens: s.integer("Model input tokens."),
      output_tokens: s.integer("Model output tokens."),
      content_chars: s.integer("Characters of page text the model received."),
      low_content: s.boolean(
        "True when the page had almost no readable text, so no answer was written and only the page fetch was charged.",
      ),
    }),
    notice: s.nullableString("Set when there is no answer: says why and what was charged."),
  }),
});

const research = defineProviderAction(service, {
  name: "research",
  operationType: "read",
  description:
    "Research a question with Sofya: it runs several searches, reads the sources and returns a Markdown report with citations. Takes up to about a minute and costs more than a search.",
  requiredScopes: [],
  inputSchema: s.actionInput(
    {
      query: s.nonEmptyString("The research question or topic.", { maxLength: 4096 }),
      topic,
      freshness,
      max_sources: s.integer("Maximum number of sources to use; defaults to 20.", { minimum: 5, maximum: 30 }),
    },
    ["query"],
    "Research parameters.",
  ),
  outputSchema: s.looseRequiredObject("Research report returned by Sofya.", {
    query: s.string("The research question."),
    report: s.string("The report as Markdown, with citations."),
    sources: s.array(
      "Sources the report draws on.",
      s.looseRequiredObject("One source.", {
        title: s.string("Source title."),
        url: s.string("Source URL."),
        fetched: s.boolean("Whether the full page was read rather than only its snippet."),
        published_date: s.nullableString("Publication date as YYYY-MM-DD, when known."),
      }),
    ),
    sub_queries: s.array("The searches that were run.", s.string("One search query.")),
    credits_used: creditsUsed,
    credits_remaining: creditsRemaining,
    usage: s.looseObject("Token counts for the report.", {
      input_tokens: s.integer("Model input tokens."),
      output_tokens: s.integer("Model output tokens."),
    }),
  }),
});

export const sofyaActions: ActionDefinition[] = [search, fetchPages, extract, research];
