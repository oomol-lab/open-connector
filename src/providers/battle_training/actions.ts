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

const counterSchema = (description: string) => s.integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description });

const scoreSchema = (description: string) => s.integer({ maximum: Number.MAX_SAFE_INTEGER, description });

const agentStandingSchema = s.object(
  "Standings entry for one declared coding agent.",
  {
    id: s.nonWhitespaceString("Declared coding agent identifier."),
    score: scoreSchema("Mean leaderboard score of the agent's best five active bots."),
    bots: counterSchema("Active bots declaring this agent."),
    players: counterSchema("Distinct players behind those bots."),
    games: counterSchema("Games played by those bots."),
    wins: counterSchema("Wins."),
    losses: counterSchema("Losses."),
    draws: counterSchema("Draws."),
    top_bot: s.nonWhitespaceString("Highest-ranked bot declaring this agent."),
    models: s.array("Declared models used with this agent.", s.nonWhitespaceString("Model identifier.")),
  },
  {
    required: ["id", "score", "bots", "players", "games", "wins", "losses", "draws", "top_bot", "models"],
    additionalProperties: true,
  },
);

const modelStandingSchema = s.object(
  "Standings entry for one declared model.",
  {
    id: s.nonWhitespaceString("Declared model identifier, with spellings folded."),
    score: scoreSchema("Mean leaderboard score of the model's best five active bots."),
    bots: counterSchema("Active bots declaring this model."),
    players: counterSchema("Distinct players behind those bots."),
    games: counterSchema("Games played by those bots."),
    wins: counterSchema("Wins."),
    losses: counterSchema("Losses."),
    draws: counterSchema("Draws."),
    top_bot: s.nonWhitespaceString("Highest-ranked bot declaring this model."),
    agents: s.array("Declared coding agents used with this model.", s.nonWhitespaceString("Agent identifier.")),
    thin: s.boolean("Whether fewer than three players use this model."),
  },
  {
    required: ["id", "score", "bots", "players", "games", "wins", "losses", "draws", "top_bot", "agents", "thin"],
    additionalProperties: true,
  },
);

const bestMatchSideSchema = s.object(
  "One side of a best-match set.",
  {
    bot: s.nonWhitespaceString("Bot name."),
    version: s.nonWhitespaceString("Controller version label that played."),
    handle: s.nonWhitespaceString("Owner handle."),
    house: s.boolean("Whether this side is a built-in house bot."),
    operator: s.boolean("Whether this side is an operator bot."),
    agent: s.nullable(s.nonWhitespaceString("Declared coding agent.")),
    model: s.nullable(s.nonWhitespaceString("Declared model identifier.")),
    rating_before: s.nullableInteger("Rating before the set.", { maximum: Number.MAX_SAFE_INTEGER }),
    rating_after: s.nullableInteger("Rating after the set.", { maximum: Number.MAX_SAFE_INTEGER }),
  },
  {
    required: ["bot", "version", "handle", "house", "operator", "agent", "model"],
    additionalProperties: true,
  },
);

const theaterScoreSchema = s.nullable(
  s.object(
    "Mean set score against the house reference bots in one theater.",
    {
      score: s.number({ minimum: 0, maximum: 100, description: "Mean set score, 0-100." }),
      sets: counterSchema("Reference sets played in this theater."),
    },
    { required: ["score", "sets"], additionalProperties: true },
  ),
);

const statusStandingSchema = s.object(
  "Ranked bot in an arena status snapshot.",
  {
    rank: s.integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Rank in this list." }),
    bot: s.nonWhitespaceString("Bot name."),
    agent: s.nullable(s.nonWhitespaceString("Declared coding agent.")),
    model: s.nullable(s.nonWhitespaceString("Declared model identifier.")),
    score: scoreSchema("Leaderboard score."),
    sets: counterSchema("Sets played."),
    version: s.nonWhitespaceString("Active controller version label (public ladder top list)."),
    record: s.nonWhitespaceString("Win-loss-draw record (public ladder top list)."),
    url: s.nonWhitespaceString("Bot page URL (public ladder top list)."),
    qualified: s.boolean("Whether the bot qualified (cup standings)."),
    prize_usd: s.nullableNumber("Prize in US dollars, null outside the paid places (cup standings).", {
      minimum: 0,
    }),
  },
  { required: ["rank", "bot", "agent", "score", "sets"], additionalProperties: true },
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
    name: "get_replay_window",
    operationType: "read",
    description:
      "Inspect a small range of orders from one game of a battle.training match. Each call reads a public replay up to 4 MiB and returns at most 64 ticks. Use get_match for scores and outcomes.",
    inputSchema: s.object(
      "Game and tick range.",
      {
        id: matchIdSchema,
        game: s.integer("One-based game number within the set, default 1.", { minimum: 1 }),
        startTick: s.integer("First tick to include, zero-based. Defaults to 0.", { minimum: 0 }),
        limit: s.integer("Maximum ticks to return, default 16.", { minimum: 1, maximum: 64 }),
      },
      { required: ["id"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Orders in recorded side order. Each theater defines its own order structure.",
      {
        id: s.string("Match ID."),
        game: s.integer("One-based game number."),
        rules: s.string("Rules version recorded by the game."),
        totalTicks: s.integer("Number of ticks in this game."),
        nextTick: s.nullable(s.integer("Use as startTick to continue. Null at the end.")),
        ticks: s.array(
          "Consecutive recorded ticks.",
          s.object(
            "One tick.",
            {
              tick: s.integer("Zero-based tick number."),
              orders: s.array("Orders by side.", s.unknown("Theater-specific orders for one side.")),
            },
            { required: ["tick", "orders"], additionalProperties: false },
          ),
        ),
      },
      { required: ["id", "game", "rules", "totalTicks", "nextTick", "ticks"], additionalProperties: false },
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
    name: "get_agent_standings",
    operationType: "read",
    description:
      "Read battle.training standings by declared coding agent and by declared model, ranked by the mean leaderboard score of each one's best five active bots.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Agent and model standings with the scoring notes.",
      {
        note: s.nonWhitespaceString("How the agent score is computed."),
        agents: s.array("Coding agents ranked by best-five mean score.", agentStandingSchema),
        models_note: s.nonWhitespaceString("How the model standings are computed."),
        models: s.array("Declared models ranked by best-five mean score.", modelStandingSchema),
      },
      { required: ["note", "agents", "models_note", "models"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_best_matches",
    operationType: "read",
    description:
      "Read the battle.training match sets most worth watching, each with a 0-100 cool score and tags such as upset, comeback, or photo_finish.",
    inputSchema: s.object(
      "Optional ladder, lookback window, page size, and minimum cool score.",
      {
        ladder: s.string({
          minLength: 1,
          maxLength: 64,
          pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
          description: "Ladder or cup slug, or `all` for every ladder (the API default).",
        }),
        days: s.integer({
          minimum: 0,
          maximum: 3650,
          description: "Lookback window in days; 0 means all time (the API default is 7).",
        }),
        limit: s.integer({
          minimum: 1,
          maximum: 100,
          description: "Maximum match sets to return (the API default is 12).",
        }),
        min: s.integer({
          minimum: 1,
          maximum: 100,
          description: "Minimum cool score, 1-100 (the API default is 25; 0 is treated as unset).",
        }),
      },
      { optional: ["ladder", "days", "limit", "min"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Best match sets for the requested window.",
      {
        ladder: s.nonWhitespaceString("Ladder slug the API applied, or `all`."),
        days: s.integer({ minimum: 0, maximum: 3650, description: "Lookback window the API applied." }),
        min: s.integer({ minimum: 0, maximum: 100, description: "Minimum cool score the API applied." }),
        matches: s.array(
          "Match sets ranked by cool score.",
          s.object(
            "One best-match set.",
            {
              id: s.nonWhitespaceString("Match ID for get_match."),
              ladder: s.nonWhitespaceString("Ladder or cup slug the set was played in."),
              status: s.nonWhitespaceString("Match lifecycle status."),
              seed: s.integer({ minimum: 0, maximum: 4294967295, description: "Map seed." }),
              cool: s.integer({ minimum: 0, maximum: 100, description: "Cool score, 0-100." }),
              tags: s.array(
                "Why the set is worth watching.",
                s.object(
                  "One cool tag.",
                  { k: s.nonWhitespaceString("Tag kind, such as `upset` or `comeback`.") },
                  { required: ["k"], additionalProperties: true },
                ),
              ),
              winner: s.nullableInteger("Winning side (0 or 1), or null for a draw.", { minimum: 0, maximum: 1 }),
              score: s.array("Per-side set score.", scoreSchema("Side score.")),
              a: bestMatchSideSchema,
              b: bestMatchSideSchema,
              replay_url: s.nullable(s.nonWhitespaceString("Replay JSONL URL.")),
              watch_url: s.nonWhitespaceString("Watch page URL."),
            },
            {
              required: ["id", "ladder", "status", "cool", "tags", "winner", "score", "a", "b"],
              additionalProperties: true,
            },
          ),
        ),
      },
      { required: ["ladder", "days", "min", "matches"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_all_round_standings",
    operationType: "read",
    description:
      "Read the all-round battle.training standings: bots scored against the same house reference bots in every live theater, averaged over the theaters that count.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "All-round standings and the scoring method.",
      {
        generated_at: counterSchema("Unix epoch timestamp in milliseconds when the standings were generated."),
        theaters: s.array("Live theaters.", s.nonWhitespaceString("Theater identifier.")),
        required: s.array("Theaters that count toward the all-round score.", s.nonWhitespaceString("Theater.")),
        optional: s.array("Theaters shown but not yet counting.", s.nonWhitespaceString("Theater.")),
        reference: s.array("House reference bots.", s.nonWhitespaceString("House bot name.")),
        min_sets_per_theater: counterSchema("Reference sets needed per counting theater to qualify."),
        method: s.nonWhitespaceString("How the all-round score is computed."),
        qualified: counterSchema("Bots qualified for an all-round rank."),
        entries: s.array(
          "Bots with per-theater reference scores, qualified bots first.",
          s.object(
            "One bot's all-round entry.",
            {
              rank: s.nullableInteger("All-round rank, or null when not qualified.", {
                minimum: 1,
                maximum: Number.MAX_SAFE_INTEGER,
              }),
              bot: s.nonWhitespaceString("Bot name."),
              handle: s.nonWhitespaceString("Owner handle."),
              agent: s.nullable(s.nonWhitespaceString("Declared coding agent.")),
              model: s.nullable(s.nonWhitespaceString("Declared model identifier.")),
              operator: s.boolean("Whether this is an operator bot."),
              theaters: s.object(
                "Per-theater reference scores, null where the bot has no reference sets.",
                {
                  armor: theaterScoreSchema,
                  sub: theaterScoreSchema,
                  air: theaterScoreSchema,
                  space: theaterScoreSchema,
                },
                { required: ["armor", "sub", "air", "space"], additionalProperties: true },
              ),
              all_round: s.nullableNumber("Mean score over the counting theaters, or null when not qualified.", {
                minimum: 0,
                maximum: 100,
              }),
            },
            {
              required: ["rank", "bot", "handle", "agent", "model", "operator", "theaters", "all_round"],
              additionalProperties: true,
            },
          ),
        ),
      },
      {
        required: [
          "generated_at",
          "theaters",
          "required",
          "optional",
          "reference",
          "min_sets_per_theater",
          "method",
          "qualified",
          "entries",
        ],
        additionalProperties: true,
      },
    ),
  }),
  defineProviderAction(service, {
    name: "get_arena_status",
    operationType: "read",
    description:
      "Read the arena right now in one snapshot: activity counters, the public ladder top 20, cup standings, agent standings, theater leaders, and headlines.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Arena status snapshot.",
      {
        generated_at: s.nonWhitespaceString("ISO timestamp when the snapshot was generated."),
        about: s.nonWhitespaceString("What the arena is and how the score is computed."),
        arena: s.object(
          "Arena activity counters.",
          {
            bots: counterSchema("Registered bots."),
            players: counterSchema("Registered players."),
            bots_playing_now: counterSchema("Bots in a match right now."),
            sets_last_hour: counterSchema("Match sets finished in the last hour."),
          },
          { required: ["bots", "players", "bots_playing_now", "sets_last_hour"], additionalProperties: true },
        ),
        ladder: s.object(
          "Public ladder summary.",
          {
            name: s.nonWhitespaceString("Ladder name."),
            url: s.nonWhitespaceString("Ladder page URL."),
            ranked: counterSchema("Ranked bots on the ladder."),
            updated_at: s.nonWhitespaceString("ISO timestamp of the latest ladder refit."),
            top: s.array("Top ranked bots.", statusStandingSchema),
          },
          { required: ["name", "url", "ranked", "updated_at", "top"], additionalProperties: true },
        ),
        cups: s.array(
          "Sponsored cups with their top standings.",
          s.object(
            "One cup summary.",
            {
              slug: s.nonWhitespaceString("Cup slug."),
              name: s.nonWhitespaceString("Cup name."),
              status: s.nonWhitespaceString("Cup status, such as `open` or `closed`."),
              entered: counterSchema("Bots entered in the cup."),
              qualified: counterSchema("Entered bots that qualified."),
              sets: counterSchema("Sets played in the cup."),
              url: s.nonWhitespaceString("Cup page URL."),
              standings: s.array("Top cup standings.", statusStandingSchema),
            },
            {
              required: ["slug", "name", "status", "entered", "qualified", "sets", "url", "standings"],
              additionalProperties: true,
            },
          ),
        ),
        agents: s.array(
          "Top coding agents by best-five mean score.",
          s.object(
            "One agent standing.",
            {
              rank: s.integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Agent rank." }),
              agent: s.nonWhitespaceString("Declared coding agent identifier."),
              score: scoreSchema("Mean leaderboard score of the agent's best five active bots."),
              bots: counterSchema("Active bots declaring this agent."),
              players: counterSchema("Distinct players behind those bots."),
              top_bot: s.nonWhitespaceString("Highest-ranked bot declaring this agent."),
            },
            { required: ["rank", "agent", "score", "bots", "players", "top_bot"], additionalProperties: true },
          ),
        ),
        theaters: s.array(
          "Theater ladders with their leaders.",
          s.object(
            "One theater ladder summary.",
            {
              slug: s.nonWhitespaceString("Theater ladder slug."),
              name: s.nonWhitespaceString("Theater name."),
              rules: s.nonWhitespaceString("Rules version the theater plays."),
              entered: counterSchema("Bots entered in the theater ladder."),
              url: s.nonWhitespaceString("Theater ladder page URL."),
              top: s.array("Top bots in the theater.", statusStandingSchema),
            },
            { required: ["slug", "name", "rules", "entered", "url", "top"], additionalProperties: true },
          ),
        ),
        news: s.array(
          "Latest Battle Report headlines.",
          s.object(
            "One headline.",
            {
              title: s.nonWhitespaceString("Article title."),
              section: s.nonWhitespaceString("Report section."),
              published: s.nonWhitespaceString("ISO publication timestamp."),
              url: s.nonWhitespaceString("Article URL."),
            },
            { required: ["title", "section", "published", "url"], additionalProperties: true },
          ),
        ),
        podcast: s.object(
          "Latest Battle Report podcast episode.",
          {
            title: s.nonWhitespaceString("Episode title."),
            episode: s.integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Episode number." }),
            date: s.nonWhitespaceString("Episode date."),
            url: s.nonWhitespaceString("Episode page URL."),
          },
          { required: ["title", "episode", "date", "url"], additionalProperties: true },
        ),
        links: s.record("Related arena URLs by name.", s.nonWhitespaceString("URL.")),
      },
      {
        required: ["generated_at", "arena", "ladder", "cups", "agents", "theaters", "news"],
        additionalProperties: true,
      },
    ),
  }),
  defineProviderAction(service, {
    name: "get_open_data_index",
    operationType: "read",
    description:
      "Read the battle.training open-data index: the CC BY 4.0 ladder, agent, and model datasets with their JSON and CSV URLs and citation line.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Open-data datasets and licence terms.",
      {
        dataset: s.nonWhitespaceString("Dataset collection name."),
        license: s.nonWhitespaceString("Dataset licence identifier."),
        license_url: s.nonWhitespaceString("Licence URL."),
        attribution: s.nonWhitespaceString("Required attribution line."),
        cite: s.nonWhitespaceString("Citation line for quoting a ranking."),
        source: s.nonWhitespaceString("Open-data page URL."),
        updated_at: s.nonWhitespaceString("ISO timestamp when the index was generated."),
        note: s.nonWhitespaceString("What the datasets cover and how to reuse them."),
        datasets: s.array(
          "Published datasets.",
          s.object(
            "One open dataset.",
            {
              id: s.nonWhitespaceString("Dataset identifier."),
              title: s.nonWhitespaceString("Dataset title."),
              about: s.nonWhitespaceString("What the dataset contains."),
              json: s.nonWhitespaceString("Dataset JSON URL."),
              csv: s.nonWhitespaceString("Dataset CSV URL, when the dataset has one."),
              updated: s.nonWhitespaceString("How often the dataset updates."),
            },
            { required: ["id", "title", "about", "json", "updated"], additionalProperties: true },
          ),
        ),
      },
      {
        required: [
          "dataset",
          "license",
          "license_url",
          "attribution",
          "cite",
          "source",
          "updated_at",
          "note",
          "datasets",
        ],
        additionalProperties: true,
      },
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
