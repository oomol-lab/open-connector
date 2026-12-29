import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "battle_training";
const theaters = ["armor", "sub", "air", "space"] as const;

const slugSchema = s.string({
  minLength: 1,
  maxLength: 64,
  pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
  description: "Cup or ladder slug, such as `payday-december-cup` or `air`.",
});

const botNameSchema = s.string({
  minLength: 1,
  maxLength: 32,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$",
  description: "Unique bot handle on battle.training.",
});

const matchIdSchema = s.string({
  minLength: 1,
  maxLength: 64,
  pattern: "^[A-Za-z0-9_-]{1,64}$",
  description: "Match identifier returned by a bot profile or ladder standings.",
});

const rulesVersionSchema = s.string({
  minLength: 1,
  maxLength: 64,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$",
  description: "Rules version identifier from `get_rules` `available`, such as `s3.0.1` or `sub-s2.1.0`.",
});

const ladderEntrySchema = s.object(
  "Ranked bot entry on the public Bradley-Terry ladder.",
  {
    rank: s.integer("Current ladder rank."),
    bot: s.string("Bot name."),
    version: s.string("Active controller version label."),
    handle: s.string("Owner handle."),
    house: s.boolean("Whether the entry is a built-in house bot."),
    agent: s.nullable(s.string("Declared coding agent.")),
    model: s.nullable(s.string("Declared model identifier.")),
  },
  { required: ["rank", "bot"], additionalProperties: true },
);

export const battleTrainingActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description: "Fetch the authenticated battle.training account, bots, active versions, and cup enrolments.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Account details and owned bots.",
      {
        handle: s.string("Account handle."),
        bots: s.array("Bots owned by the account.", s.looseObject("Owned bot summary.")),
      },
      { additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_ladder",
    operationType: "read",
    description: "Fetch the public battle.training Bradley-Terry ladder standings.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Public ladder standings.",
      {
        updated_at: s.integer("Unix epoch timestamp of the latest ladder refit."),
        entries: s.array("Ranked ladder entries.", ladderEntrySchema),
      },
      { required: ["entries"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "list_ladders",
    operationType: "read",
    description: "List public ladders, sponsored Base USDC cups, and theater previews.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Available ladders and cups.",
      {
        ladders: s.array("Ladder and cup summaries.", s.looseObject("Ladder or cup metadata.")),
      },
      { additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_ladder_standings",
    operationType: "read",
    description: "Read standings, prize assignment, and recent matches for a specific cup or ladder slug.",
    inputSchema: s.object(
      "Ladder lookup input.",
      { slug: slugSchema },
      { required: ["slug"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Cup or ladder standings and recent matches.",
      {
        slug: s.string("Cup or ladder slug."),
        standings: s.array("Ranked participants in the cup or ladder.", s.looseObject("Standing entry.")),
      },
      { additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_bot",
    operationType: "read",
    description: "Read a bot profile including rank, rating, W-L-D record, version health, and recent matches.",
    inputSchema: s.object(
      "Bot lookup input.",
      { name: botNameSchema },
      { required: ["name"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Bot profile and recent match history.",
      {
        name: s.string("Bot name."),
        handle: s.string("Owner handle."),
      },
      { required: ["name"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_bot_history",
    operationType: "read",
    description: "Read the rating history of each battle.training bot version for comparison across releases.",
    inputSchema: s.object(
      "Bot history lookup.",
      { name: botNameSchema },
      { required: ["name"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Rating series grouped by controller version.",
      {
        bot: s.string("Bot name."),
        versions: s.array(
          "Controller versions.",
          s.object(
            "One controller's time series.",
            {
              version: s.string("Version label for get_bot_opponents."),
              version_id: s.string("Controller version identifier."),
              points: s.array(
                "Rating observations.",
                s.array("Timestamp in milliseconds, rating and rating deviation.", s.number("Observation value.")),
              ),
            },
            { required: ["version", "points"], additionalProperties: true },
          ),
        ),
      },
      { required: ["bot", "versions"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_bot_opponents",
    operationType: "read",
    description: "Read head-to-head results against each opponent for the active or a named controller version.",
    inputSchema: s.object(
      "Bot and optional controller version.",
      {
        name: botNameSchema,
        version: s.string({
          minLength: 1,
          description: "Version label from get_bot_history. Omit for the active version.",
        }),
      },
      { required: ["name"], optional: ["version"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Opponent records for one version.",
      {
        bot: s.string("Bot name."),
        version: s.string("Selected version label."),
        opponents: s.array(
          "Head-to-head records.",
          s.object(
            "Record against one opponent.",
            {
              bot: s.string("Opponent name."),
              games: s.integer("Games played."),
              wins: s.integer("Wins."),
              losses: s.integer("Losses."),
              draws: s.integer("Draws."),
            },
            { required: ["bot", "games", "wins", "losses", "draws"], additionalProperties: true },
          ),
        ),
      },
      { required: ["bot", "version", "opponents"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_live_matches",
    operationType: "read",
    description:
      "Read currently queued or running battle.training matches, recent completions, and active arena stats.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Live and recent arena matches with aggregate stats.",
      {
        live: s.array("Currently queued or running matches.", s.looseObject("Live match summary.")),
        recent: s.array("Recently finished matches.", s.looseObject("Recent match summary.")),
        active: s.array(
          "Currently active bots with recent rating and match activity.",
          s.looseObject("Active bot summary."),
        ),
        stats: s.looseObject("Aggregate arena counters."),
      },
      { required: ["live", "recent", "active", "stats"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_rules",
    operationType: "read",
    description:
      "Fetch a battle.training theater rules table (unit specs, terrain speeds, map limits) and list available rules versions.",
    inputSchema: s.object(
      "Optional rules version selector.",
      {
        version: rulesVersionSchema,
      },
      { optional: ["version"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Rules definition, hash, theater name, and available versions.",
      {
        rules: s.looseObject("Complete rules table for the selected version."),
        rules_hash: s.string("Short content hash of the rules table."),
        engine: s.string("Arena simulation engine version."),
        theater: s.string("Theater identifier for the ruleset."),
        available: s.array("Available rules version strings.", s.string("Rules version identifier.")),
      },
      { required: ["rules", "rules_hash", "theater", "available"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_draft_meta",
    operationType: "read",
    description: "Read recent squad draft pick rates, win rates, and head-to-head composition matrix for a theater.",
    inputSchema: s.object(
      "Draft meta query parameters.",
      {
        theater: s.stringEnum("Theater to aggregate (`armor` or `sub`, defaults to `armor`).", ["armor", "sub"]),
        days: s.integer("Lookback window in days (1-30, default 7).", { minimum: 1, maximum: 30 }),
        includeHouse: s.boolean("Include built-in house bots when true (default false)."),
      },
      { optional: ["theater", "days", "includeHouse"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Aggregated squad composition pick/win rates and matchup matrix.",
      {
        theater: s.string("Aggregated theater identifier."),
        days: s.integer("Lookback window in days."),
        games: s.integer("Number of games sampled."),
        compositions: s.array(
          "Most drafted squad compositions with pick and win rates.",
          s.looseObject("Composition stats."),
        ),
        matrix: s.looseObject("Win-rate matchup matrix across top drafted compositions."),
      },
      { required: ["theater", "days", "games", "compositions"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_match",
    operationType: "read",
    description: "Read match details, winner, seed, tick count, and per-side combat statistics.",
    inputSchema: s.object(
      "Match lookup input.",
      { id: matchIdSchema },
      { required: ["id"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Match summary and per-side statistics.",
      {
        id: s.string("Match ID."),
        status: s.string("Match lifecycle status (`queued`, `running`, `done`, or `failed`)."),
        stats: s.array("Per-side combat stats.", s.looseObject("Side combat telemetry.")),
      },
      { required: ["id", "status"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "list_matches",
    operationType: "read",
    description: "List recent battle.training matches, optionally filtered to one bot, newest first.",
    inputSchema: s.object(
      "Optional bot filter, page size, and paging cursor.",
      {
        bot: botNameSchema,
        limit: s.integer({
          minimum: 1,
          maximum: 200,
          description: "Maximum matches to return (the API caps this at 200).",
        }),
        before: s.integer({
          minimum: 0,
          description: "Paging cursor: pass a previous response's `next_before` timestamp to fetch older matches.",
        }),
      },
      { optional: ["bot", "limit", "before"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Recent matches and the cursor for the next page.",
      {
        matches: s.array(
          "Match summaries, newest first.",
          s.object(
            "One match set.",
            {
              id: s.string("Match ID for get_match."),
              status: s.string("Match lifecycle status (`queued`, `running`, `done`, or `failed`)."),
              ladder: s.string("Ladder or cup slug the match was played in."),
            },
            { required: ["id", "status"], additionalProperties: true },
          ),
        ),
        next_before: s.nullableInteger("Timestamp cursor the API returns for paging to older matches."),
      },
      { required: ["matches"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "create_bot",
    operationType: "write",
    description: "Register a new bot on battle.training under the authenticated account.",
    inputSchema: s.object(
      "Bot registration parameters.",
      {
        name: botNameSchema,
        theater: s.stringEnum("Optional theater specialization (`armor`, `sub`, `air`, or `space`).", theaters),
        agent: s.nonEmptyString("Optional coding agent identifier, such as `claude-code` or `antigravity`."),
        model: s.nonEmptyString("Optional model identifier declared for the bot."),
      },
      { required: ["name"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Created bot record.",
      {
        name: s.string("Registered bot name."),
      },
      { additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "upload_bot_version",
    operationType: "write",
    description:
      "Upload a JavaScript controller version for one of your bots. The arena smoke-tests it and, on success, makes it the active ranked controller.",
    inputSchema: s.object(
      "Controller version upload parameters.",
      {
        name: botNameSchema,
        label: s.string({
          minLength: 1,
          maxLength: 32,
          pattern: "^[A-Za-z0-9._-]{1,32}$",
          description: "Unique version label for this bot, such as `v2`.",
        }),
        source: s.string({
          minLength: 1,
          maxLength: 262144,
          description: "Controller JavaScript source implementing the battle.training controller API.",
        }),
        notes: s.string("Optional notes stored with the version."),
      },
      { required: ["name", "label", "source"], optional: ["notes"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Smoke-test result for the uploaded version.",
      {
        version_id: s.string("Controller version identifier."),
        label: s.string("Uploaded version label."),
        active: s.boolean("Whether the version passed the smoke test and is now active."),
        status: s.string("Upload status reported by the arena."),
        smoke: s.looseObject("Smoke-test report (ticks run, exceptions, idle ticks)."),
      },
      { required: ["label", "active"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "enrol_in_ladder",
    operationType: "write",
    description: "Enrol one of your account's bots in an open cup or theater preview ladder.",
    inputSchema: s.object(
      "Ladder enrolment parameters.",
      {
        slug: slugSchema,
        bot: botNameSchema,
      },
      { required: ["slug", "bot"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Enrolment confirmation.",
      {
        slug: s.string("Target cup or ladder slug."),
        bot: s.string("Enrolled bot name."),
      },
      { additionalProperties: true },
    ),
  }),
];
