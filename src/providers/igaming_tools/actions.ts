import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "igaming_tools";

const cursorField = s.nonEmptyString(
  "Opaque cursor from a previous response's nextCursor. Repeat the same filters and ordering on subsequent pages.",
);
const pageSizeField = s.integer("Number of results per page.", { minimum: 1, maximum: 100 });
const nextCursorField = s.nullableString("Cursor for the next page, or null on the last page.");

const nameSlugSchema = (description: string) =>
  s.looseObject(
    description,
    {
      slug: s.string("Slug used in request filters and detail lookups."),
      name: s.string("Display name."),
    },
    { optional: ["slug", "name"] },
  );

const slotSummarySchema = s.looseObject(
  "One slot game in a list.",
  {
    slug: s.string("Slot slug for get_slot."),
    name: s.string("Slot name."),
    provider: nameSlugSchema("Studio that publishes the slot."),
    game_category: s.string("Game category, such as video_slot or crash."),
    rtp_default: s.nullableString("Default return-to-player percentage as a decimal string, such as 96.50."),
    volatility: s.nullableString("Volatility level reported for the slot."),
    max_win: s.nullableInteger("Maximum win as a multiple of the stake."),
    mechanic: s.nullableString("Win mechanic, such as lines, ways, cluster, or scatter_pays."),
    release_date: s.nullableString("Release date in YYYY-MM-DD format, when known."),
  },
  {
    optional: [
      "slug",
      "name",
      "provider",
      "game_category",
      "rtp_default",
      "volatility",
      "max_win",
      "mechanic",
      "release_date",
    ],
  },
);

const brandSummarySchema = s.looseObject(
  "One studio or regulator in a list.",
  {
    slug: s.string("Slug for detail lookups and news filters."),
    kind: s.nullableString("Brand kind, such as slot_provider or regulator."),
    name: s.string("Display name."),
    aliases: s.array("Other names the brand is known by.", s.string("An alias.")),
    news_count: s.nullableInteger("Number of news articles linked to the brand."),
  },
  { optional: ["slug", "kind", "name", "aliases", "news_count"] },
);

const newsArticleSchema = s.looseObject(
  "One industry news article.",
  {
    id: s.string("Article ID."),
    title_en: s.nullableString("Article title in English."),
    published_at: s.nullableString("Publication time in ISO 8601 format."),
    language: s.nullableString("ISO 639-1 language of the original article."),
    brand: s.nullable(nameSlugSchema("Studio or regulator the article is about.")),
    host: s.nullableString("Website that published the article."),
    url: s.nullableString("Link to the original article."),
  },
  { optional: ["id", "title_en", "published_at", "language", "brand", "host", "url"] },
);

export const igamingToolsActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_slots",
    operationType: "read",
    description: "Search online slot games by name, studio, RTP range, volatility, mechanic, and release date.",
    inputSchema: s.actionInput(
      {
        search: s.nonEmptyString("Case-insensitive substring of the slot name or one of its aliases."),
        provider: s.nonEmptyString("Studio slug from list_providers, matched exactly."),
        game_category: s.stringEnum("Game category.", [
          "video_slot",
          "crash",
          "instant_win",
          "scratch",
          "table",
          "live",
          "other",
          "unknown",
        ]),
        volatility: s.stringEnum("Volatility level.", ["low", "med_low", "medium", "med_high", "high", "very_high"]),
        mechanic: s.stringEnum("Win mechanic.", [
          "lines",
          "ways",
          "variable_ways",
          "megaways",
          "cluster",
          "scatter_pays",
        ]),
        has_bonus_buy: s.boolean("Keep only slots with (true) or without (false) a bonus buy."),
        rtp_min: s.number("Lowest default RTP percentage, such as 96.", { minimum: 0, maximum: 100 }),
        rtp_max: s.number("Highest default RTP percentage.", { minimum: 0, maximum: 100 }),
        released_after: s.date("Earliest release date, inclusive. Slots without a release date are excluded."),
        released_before: s.date("Latest release date, inclusive. Slots without a release date are excluded."),
        ordering: s.stringEnum("Sort order.", ["release_date", "-release_date", "captured_at", "-captured_at"]),
        page_size: pageSizeField,
        cursor: cursorField,
      },
      [],
      "Input for Search Slots.",
    ),
    outputSchema: s.actionOutput({
      slots: s.array("Matching slots.", slotSummarySchema),
      nextCursor: nextCursorField,
    }),
  }),
  defineProviderAction(service, {
    name: "get_slot",
    operationType: "read",
    description:
      "Get one slot's full record: its RTP versions, volatility, max win, bet limits, bonus buy options and costs, features, and themes.",
    inputSchema: s.actionInput(
      { slug: s.nonEmptyString("Slot slug from search_slots.") },
      ["slug"],
      "Input for Get Slot.",
    ),
    outputSchema: s.actionOutput({
      slot: s.looseObject(
        "The slot record.",
        {
          slug: s.string("Slot slug."),
          name: s.string("Slot name."),
          provider: nameSlugSchema("Studio that publishes the slot."),
          rtp_default: s.nullableString("Default RTP percentage as a decimal string."),
          rtp_variants: s.array(
            "RTP versions an operator can choose from.",
            s.looseObject(
              "One RTP version.",
              { rtp: s.string("RTP percentage."), is_default: s.boolean("Whether this is the default version.") },
              { optional: ["rtp", "is_default"] },
            ),
          ),
          bonus_buys: s.array(
            "Bonus buy options with their cost as a stake multiple.",
            s.looseObject(
              "One bonus buy option.",
              {
                label: s.string("Option name."),
                cost: s.string("Cost as a stake multiple."),
                effect: s.string("What the purchase triggers."),
                is_default: s.boolean("Whether this is the default option."),
              },
              { optional: ["label", "cost", "effect", "is_default"] },
            ),
          ),
          features: s.array("Game features.", nameSlugSchema("One feature.")),
          themes: s.array("Game themes.", nameSlugSchema("One theme.")),
        },
        { optional: ["slug", "name", "provider", "rtp_default", "rtp_variants", "bonus_buys", "features", "themes"] },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_providers",
    operationType: "read",
    description: "List slot studios, optionally filtered by name or country.",
    inputSchema: s.actionInput(
      {
        search: s.nonEmptyString("Substring of the studio name or one of its aliases."),
        country: s.nonEmptyString("Country name, matched exactly."),
        page_size: pageSizeField,
        cursor: cursorField,
      },
      [],
      "Input for List Providers.",
    ),
    outputSchema: s.actionOutput({
      providers: s.array("Matching studios.", brandSummarySchema),
      nextCursor: nextCursorField,
    }),
  }),
  defineProviderAction(service, {
    name: "get_provider",
    operationType: "read",
    description:
      "Get one slot studio's profile: headquarters and offices, licensing jurisdiction, and counts of slots, news, and open jobs.",
    inputSchema: s.actionInput(
      { slug: s.nonEmptyString("Studio slug from list_providers.") },
      ["slug"],
      "Input for Get Provider.",
    ),
    outputSchema: s.actionOutput({
      provider: s.looseObject(
        "The studio profile.",
        {
          slug: s.string("Studio slug."),
          name: s.string("Studio name."),
          tagline: s.nullableString("Short description."),
          firmographics: s.unknownObject("Country, licensing jurisdiction, and founding year."),
          company: s.unknownObject("Headquarters and offices."),
          counts: s.unknownObject("Numbers of slots, news articles, jobs, and team members."),
        },
        { optional: ["slug", "name", "tagline", "firmographics", "company", "counts"] },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_regulators",
    operationType: "read",
    description: "List gambling regulators, such as the Malta Gaming Authority or the UK Gambling Commission.",
    inputSchema: s.actionInput(
      {
        search: s.nonEmptyString("Substring of the regulator name or one of its aliases."),
        country: s.nonEmptyString("Country name, matched exactly."),
        page_size: pageSizeField,
        cursor: cursorField,
      },
      [],
      "Input for List Regulators.",
    ),
    outputSchema: s.actionOutput({
      regulators: s.array("Matching regulators.", brandSummarySchema),
      nextCursor: nextCursorField,
    }),
  }),
  defineProviderAction(service, {
    name: "list_news",
    operationType: "read",
    description:
      "List industry news from studio and regulator websites, newest first, optionally for one studio or regulator.",
    inputSchema: s.actionInput(
      {
        brand_slug: s.nonEmptyString("Studio or regulator slug from list_providers or list_regulators."),
        language: s.stringPattern("^[a-z]{2}$", { description: "ISO 639-1 language of the original article." }),
        published_after: s.dateTime("Earliest publication time, inclusive."),
        published_before: s.dateTime("Latest publication time, exclusive."),
        page_size: pageSizeField,
        cursor: cursorField,
      },
      [],
      "Input for List News.",
    ),
    outputSchema: s.actionOutput({
      articles: s.array("Matching articles.", newsArticleSchema),
      nextCursor: nextCursorField,
    }),
  }),
];
