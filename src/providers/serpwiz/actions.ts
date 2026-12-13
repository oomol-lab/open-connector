import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "serpwiz";

const locale = {
  gl: s.nonEmptyString("Two-letter country code to search from, such as us or de."),
  hl: s.nonEmptyString("Interface language code, such as en or es."),
};

const googleSearchInputSchema = s.actionInput(
  {
    q: s.nonEmptyString("Search terms, as typed into Google."),
    ...locale,
    page: s.integer("Results page to return, 10 results per page. Each page is billed as one query.", {
      minimum: 1,
      maximum: 100,
    }),
    tbs: s.nonEmptyString(
      "Time filter: qdr:h, qdr:d, qdr:w, qdr:m or qdr:y for the past hour to year, or li:1 for verbatim.",
    ),
  },
  ["q"],
  "Input parameters for a live Google web search.",
);

const googleMapsInputSchema = s.requireAnyProperty(
  s.actionInput(
    {
      q: s.nonEmptyString("What to find on Google Maps, such as dentists in austin tx."),
      place_id: s.nonEmptyString("Google Place ID to look up a single place instead of searching."),
      num: s.integer("Number of places to return. Up to 200 places are billed as one query.", {
        minimum: 1,
        maximum: 200,
      }),
      location: s.nonEmptyString("Place name to search around, such as Austin, TX."),
      ...locale,
      lat: s.number("Latitude to center the search on.", { minimum: -90, maximum: 90 }),
      lng: s.number("Longitude to center the search on.", { minimum: -180, maximum: 180 }),
      radius_km: s.number("Search radius around lat and lng, in kilometers.", { exclusiveMinimum: 0, maximum: 100 }),
      place_details: s.boolean("Whether to include detailed place information."),
      reviews: s.boolean("Whether to include reviews for each place."),
      max_reviews: s.integer("Maximum reviews per place when reviews is true.", { minimum: 1, maximum: 1000 }),
      popular_times: s.boolean("Whether to include popular times for each place."),
    },
    [],
    "Input parameters for a Google Maps search. Provide q or place_id.",
  ),
  ["q", "place_id"],
);

export const serpwizActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "google_search",
    operationType: "read",
    description:
      "Run a live Google web search and return organic results, ads, top stories, the knowledge panel and related searches. Costs one SerpWiz query.",
    inputSchema: googleSearchInputSchema,
    outputSchema: s.object(
      "Google results page.",
      {
        search_term: s.string("The query as Google understood it."),
        results: s.array(
          "Organic results in page order, each with position, title, url, description and an optional date.",
          s.looseObject("One organic Google result."),
        ),
        ads: s.array("Paid results, when Google shows them.", s.looseObject("One ad.")),
        top_stories: s.array("News carousel items, when present.", s.looseObject("One top story.")),
        knowledge_panel: s.looseObject("Entity panel; fields are empty strings when the page has no panel."),
        related_keywords: s.looseObject("Related searches, People Also Ask questions and any spelling suggestion."),
        next_page: s.integer("Value to pass as page for the next page; absent on the last page."),
        next_start: s.integer("Zero-based offset of the next page's first result; absent on the last page."),
      },
      {
        required: ["results"],
        optional: [
          "search_term",
          "ads",
          "top_stories",
          "knowledge_panel",
          "related_keywords",
          "next_page",
          "next_start",
        ],
        additionalProperties: true,
      },
    ),
  }),
  defineProviderAction(service, {
    name: "google_maps_search",
    operationType: "read",
    description:
      "Find businesses and places on Google Maps: name, category, address, coordinates, rating, review count, phone, website and hours, with optional reviews and popular times. Up to 200 places cost one SerpWiz query.",
    inputSchema: googleMapsInputSchema,
    outputSchema: s.object(
      "Google Maps places.",
      {
        results: s.array(
          "Places in result order, each with title, address, location, rating, reviewsCount, phone, website and placeId.",
          s.looseObject("One Google Maps place."),
        ),
      },
      { required: ["results"] },
    ),
  }),
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description: "Check the SerpWiz account's remaining query balance, free allowance, plan and rate limit. Free.",
    inputSchema: s.actionInput({}, [], "No input."),
    outputSchema: s.looseObject("SerpWiz account balance, allowance, plan and rate limit."),
  }),
];
