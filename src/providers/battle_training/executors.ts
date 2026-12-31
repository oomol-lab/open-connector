import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import {
  optionalBoundedInteger,
  optionalInteger,
  optionalRecord,
  optionalString,
  positiveInteger,
  requiredArray,
  requiredBoundedInteger,
  requiredNonNegativeInteger,
  requiredSafeInteger,
} from "../../core/cast.ts";
import { createJsonRequestError, definedBody, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  parseProviderJsonBodyText,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "battle_training";
const providerName = "battle.training API";
const apiBaseUrl = "https://api.battle.training/api";

interface BattleTrainingRequest {
  path: string;
  query?: Record<string, string | number | undefined>;
  method?: "GET" | "POST";
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

async function requestBattleTraining(
  context: ApiKeyProviderContext,
  input: BattleTrainingRequest,
): Promise<Record<string, unknown>> {
  const payload = await runProviderRequest({ label: providerName, signal: context.signal }, (signal) =>
    requestJson({
      providerName,
      baseUrl: apiBaseUrl,
      // Bearer tokens must never be replayed to another origin across a redirect.
      fetcher: (url, init) => context.fetcher(url, { ...init, redirect: "manual" }),
      headers: { authorization: `Bearer ${context.apiKey}` },
      signal,
      path: input.path,
      query: input.query,
      method: input.method,
      body: input.body,
      phase: input.phase,
      readError: readBattleTrainingError,
    }),
  );
  return objectPayload(payload, providerName);
}

/** battle.training reports errors as `{ error: string, message: string }`. */
async function readBattleTrainingError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, providerName, signal);
  const record = optionalRecord(payload);
  const fallback = createJsonRequestError(providerName, response.status, payload, phase);
  const message = optionalString(record?.message) ?? optionalString(record?.error) ?? fallback.message;
  if (response.status === 401 || response.status === 403) {
    return new ProviderRequestError(
      phase === "validate" ? 400 : response.status,
      message,
      payload,
      phase === "validate" ? "invalid_input" : "authorization_failed",
    );
  }
  const status = response.status === 404 ? 404 : fallback.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload), fallback.code);
}

function requiredNullableString(value: unknown, label: string): void {
  if (value !== null) {
    requiredResponseString(value, label);
  }
}

function requiredStringList(value: unknown, label: string): void {
  for (const entry of requiredArray(value, label, providerResponseError)) {
    requiredResponseString(entry, label);
  }
}

function validateStandingEntry(value: unknown, label: string, listField: "models" | "agents"): void {
  const entry = requiredResponseRecord(value, label);
  requiredResponseString(entry.id, `${label} id`);
  requiredSafeInteger(entry.score, `battle.training ${label} score`, providerResponseError);
  for (const field of ["bots", "players", "games", "wins", "losses", "draws"]) {
    requiredNonNegativeInteger(entry[field], `battle.training ${label} ${field}`, providerResponseError);
  }
  requiredResponseString(entry.top_bot, `${label} top_bot`);
  requiredStringList(entry[listField], `${label} ${listField}`);
  if (listField === "agents" && typeof entry.thin !== "boolean") {
    throw providerResponseError("battle.training model standing thin must be a boolean");
  }
}

function validateStatusStanding(value: unknown, label: string): void {
  const entry = requiredResponseRecord(value, label);
  requiredBoundedInteger(
    entry.rank,
    `battle.training ${label} rank`,
    1,
    Number.MAX_SAFE_INTEGER,
    providerResponseError,
  );
  requiredResponseString(entry.bot, `${label} bot`);
  requiredNullableString(entry.agent, `${label} agent`);
  if (entry.model !== undefined) {
    requiredNullableString(entry.model, `${label} model`);
  }
  requiredSafeInteger(entry.score, `battle.training ${label} score`, providerResponseError);
  requiredNonNegativeInteger(entry.sets, `battle.training ${label} sets`, providerResponseError);
  for (const field of ["version", "record", "url"]) {
    if (entry[field] !== undefined) {
      requiredResponseString(entry[field], `${label} ${field}`);
    }
  }
  if (entry.qualified !== undefined && typeof entry.qualified !== "boolean") {
    throw providerResponseError(`battle.training ${label} qualified must be a boolean`);
  }
  if (
    entry.prize_usd !== undefined &&
    entry.prize_usd !== null &&
    (typeof entry.prize_usd !== "number" || !Number.isFinite(entry.prize_usd) || entry.prize_usd < 0)
  ) {
    throw providerResponseError(`battle.training ${label} prize_usd must be a non-negative number or null`);
  }
}

function validateBestMatchSide(value: unknown, label: string): void {
  const side = requiredResponseRecord(value, label);
  requiredResponseString(side.bot, `${label} bot`);
  requiredResponseString(side.version, `${label} version`);
  requiredResponseString(side.handle, `${label} handle`);
  if (typeof side.house !== "boolean" || typeof side.operator !== "boolean") {
    throw providerResponseError(`battle.training ${label} house and operator must be booleans`);
  }
  requiredNullableString(side.agent, `${label} agent`);
  requiredNullableString(side.model, `${label} model`);
  for (const field of ["rating_before", "rating_after"]) {
    if (side[field] !== undefined && side[field] !== null) {
      requiredSafeInteger(side[field], `battle.training ${label} ${field}`, providerResponseError);
    }
  }
}

interface ReplayTick {
  tick: number;
  orders: unknown[];
}

// Armor and Silent Service record a header, one line per tick, then a result.
// Air and Space use the same .jsonl route for a single object with an orders array.
function replayWindow(text: string, startTick: number, limit: number) {
  const ticks: ReplayTick[] = [];
  let totalTicks = 0;
  let rules: string | undefined;
  let complete = false;
  function record(value: unknown): void {
    const orders = requiredArray(value, "replay orders", providerResponseError);
    if (totalTicks >= startTick && ticks.length < limit) ticks.push({ tick: totalTicks, orders });
    totalTicks++;
  }
  for (const [line] of text.matchAll(/[^\n\r]+/g)) {
    if (!line.trim()) continue;
    if (complete) throw providerResponseError("Unexpected data after the battle.training replay");
    const row = requiredResponseRecord(
      parseProviderJsonBodyText(line, { emptyBody: null, invalidJsonMessage: "Invalid battle.training replay JSON" }),
      "replay row",
    );
    if (rules === undefined && row.type === "header") {
      rules = requiredResponseString(row.rulesVersion, "replay rulesVersion");
      continue;
    }
    if (rules === undefined && (row.format === "air-replay-1" || row.format === "space-replay-1")) {
      rules = requiredResponseString(row.rules, "replay rules");
      for (const orders of requiredArray(row.orders, "replay orders", providerResponseError)) record(orders);
    } else if (rules !== undefined && row.type === "tick" && row.t === totalTicks) {
      record(row.o);
      continue;
    } else if (rules === undefined || row.type !== "result") {
      throw providerResponseError("Unexpected battle.training replay format or tick sequence");
    }
    if (row.ticks !== totalTicks) throw providerResponseError("Mismatched battle.training replay tick count");
    complete = true;
  }
  if (!rules || !complete) throw providerResponseError("Incomplete battle.training replay");
  const nextTick = startTick + ticks.length;
  return { rules, totalTicks, ticks, nextTick: nextTick < totalTicks ? nextTick : null };
}

const handlers: ProviderActionHandlers<typeof service, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  get_account(_input, context) {
    return requestBattleTraining(context, { path: "/me" });
  },
  async get_ladder(_input, context) {
    const result = await requestBattleTraining(context, { path: "/ladder" });
    if (!Array.isArray(result.entries)) {
      throw providerResponseError("battle.training ladder response is missing an entries array");
    }
    return result;
  },
  list_ladders(_input, context) {
    return requestBattleTraining(context, { path: "/ladders" });
  },
  get_ladder_standings(input, context) {
    const slug = encodeNonDotPathSegment(requiredInputString(input.slug, "slug"));
    return requestBattleTraining(context, { path: `/ladders/${slug}` });
  },
  async get_bot(input, context) {
    const name = encodeNonDotPathSegment(requiredInputString(input.name, "name"));
    const result = await requestBattleTraining(context, { path: `/bots/${name}` });
    if (!optionalString(result.name)) {
      throw providerResponseError("battle.training bot profile is missing a bot name");
    }
    return result;
  },
  async get_bot_history(input, context) {
    const name = requiredInputString(input.name, "name");
    const result = await requestBattleTraining(context, { path: `/bots/${encodeNonDotPathSegment(name)}/history` });
    if (result.bot !== name) {
      throw providerResponseError("battle.training history does not match the requested bot");
    }
    for (const item of requiredArray(result.versions, "versions", providerResponseError)) {
      const series = requiredResponseRecord(item, "version series");
      requiredResponseString(series.version, "version");
      for (const point of requiredArray(series.points, "points", providerResponseError)) {
        if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
          throw providerResponseError("battle.training rating observations must contain three numbers");
        }
      }
    }
    return result;
  },
  async get_bot_opponents(input, context) {
    const name = requiredInputString(input.name, "name");
    const version = input.version === undefined ? undefined : requiredInputString(input.version, "version");
    const result = await requestBattleTraining(context, {
      path: `/bots/${encodeNonDotPathSegment(name)}/opponents`,
      query: { version },
    });
    if (result.bot !== name) {
      throw providerResponseError("battle.training opponent records do not match the requested bot");
    }
    const selected = requiredResponseString(result.version, "version");
    if (version !== undefined && selected !== version) {
      throw providerResponseError("battle.training returned results for a different controller version");
    }
    for (const item of requiredArray(result.opponents, "opponents", providerResponseError)) {
      const opponent = requiredResponseRecord(item, "opponent");
      requiredResponseString(opponent.bot, "opponent name");
      for (const field of ["games", "wins", "losses", "draws"]) {
        const count = opponent[field];
        if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
          throw providerResponseError(`battle.training opponent ${field} must be a non-negative integer`);
        }
      }
    }
    return result;
  },
  async get_live_matches(_input, context) {
    const result = await requestBattleTraining(context, { path: "/live" });
    for (const match of requiredArray(result.live, "live", providerResponseError)) {
      requiredResponseRecord(match, "live match");
    }
    for (const match of requiredArray(result.recent, "recent", providerResponseError)) {
      requiredResponseRecord(match, "recent match");
    }
    for (const bot of requiredArray(result.active, "active", providerResponseError)) {
      requiredResponseRecord(bot, "active bot");
    }
    requiredResponseRecord(result.stats, "arena stats");
    return result;
  },
  async get_rules(input, context) {
    const version = input.version === undefined ? undefined : requiredInputString(input.version, "version");
    const result = await requestBattleTraining(context, {
      path: "/rules",
      query: { version },
    });
    requiredResponseRecord(result.rules, "rules table");
    requiredResponseString(result.rules_hash, "rules_hash");
    if (result.engine !== undefined) {
      requiredResponseString(result.engine, "engine");
    }
    requiredResponseString(result.theater, "theater");
    for (const entry of requiredArray(result.available, "available", providerResponseError)) {
      requiredResponseString(entry, "available rules version");
    }
    return result;
  },
  async get_draft_meta(input, context) {
    const theater = optionalString(input.theater);
    const days = input.days === undefined ? undefined : positiveInteger(input.days, "days", providerInputError);
    if (days !== undefined && days > 30) {
      throw providerInputError("days must be between 1 and 30");
    }
    const house = input.includeHouse === true ? 1 : undefined;
    const result = await requestBattleTraining(context, {
      path: "/meta",
      query: { theater, days, house },
    });
    requiredResponseString(result.theater, "theater");
    if (optionalInteger(result.days) === undefined || optionalInteger(result.games) === undefined) {
      throw providerResponseError("battle.training meta response is missing integer days or games");
    }
    if (result.matrix !== undefined) {
      requiredResponseRecord(result.matrix, "matrix");
    }
    for (const composition of requiredArray(result.compositions, "compositions", providerResponseError)) {
      requiredResponseRecord(composition, "composition entry");
    }
    return result;
  },
  async get_match(input, context) {
    const id = encodeNonDotPathSegment(requiredInputString(input.id, "id"));
    const result = await requestBattleTraining(context, { path: `/matches/${id}` });
    if (!optionalString(result.id) || !optionalString(result.status)) {
      throw providerResponseError("battle.training match detail is missing required id or status");
    }
    return result;
  },
  async get_replay_window(input, context) {
    const id = requiredInputString(input.id, "id");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw providerInputError("Invalid match ID");
    const game = input.game === undefined ? 1 : positiveInteger(input.game, "game", providerInputError);
    const startTick =
      input.startTick === undefined ? 0 : requiredNonNegativeInteger(input.startTick, "startTick", providerInputError);
    const limit = optionalBoundedInteger(input.limit, "limit", 1, 64, providerInputError) ?? 16;
    return runProviderRequest({ label: providerName, signal: context.signal }, async (signal) => {
      // Replay files are public. Never send the connection's bearer token or follow a replay_url from a match.
      const response = await context.fetcher(`${apiBaseUrl}/replays/${id}.jsonl?game=${game}`, {
        method: "GET",
        headers: { accept: "application/x-ndjson" },
        redirect: "manual",
        signal,
      });
      if (!response.ok) throw await readBattleTrainingError(response, "execute", signal);
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw providerResponseError("Expected a complete battle.training replay");
      }
      const text = await readProviderTextBody(response, "battle.training replay", 4 * 1024 * 1024, signal);
      return { id, game, ...replayWindow(text, startTick, limit) };
    });
  },
  async list_matches(input, context) {
    const bot = input.bot === undefined ? undefined : requiredInputString(input.bot, "bot");
    const limit = input.limit === undefined ? undefined : String(input.limit);
    const before =
      input.before === undefined
        ? undefined
        : typeof input.before === "number" && Number.isSafeInteger(input.before) && input.before >= 0
          ? String(input.before)
          : (() => {
              throw providerInputError("before must be a non-negative integer timestamp cursor.");
            })();
    const result = await requestBattleTraining(context, { path: "/matches", query: { bot, limit, before } });
    for (const item of requiredArray(result.matches, "matches", providerResponseError)) {
      const match = requiredResponseRecord(item, "match summary");
      requiredResponseString(match.id, "match id");
      requiredResponseString(match.status, "match status");
    }
    return result;
  },
  async get_agent_standings(_input, context) {
    const result = await requestBattleTraining(context, { path: "/agents" });
    requiredResponseString(result.note, "agents note");
    requiredResponseString(result.models_note, "models note");
    for (const entry of requiredArray(result.agents, "agents", providerResponseError)) {
      validateStandingEntry(entry, "agent standing", "models");
    }
    for (const entry of requiredArray(result.models, "models", providerResponseError)) {
      validateStandingEntry(entry, "model standing", "agents");
    }
    return result;
  },
  async get_best_matches(input, context) {
    const ladder = input.ladder === undefined ? undefined : requiredInputString(input.ladder, "ladder");
    if (ladder !== undefined && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(ladder)) {
      throw providerInputError("ladder must be a ladder slug or `all`");
    }
    const days = optionalBoundedInteger(input.days, "days", 0, 3650, providerInputError);
    const limit = optionalBoundedInteger(input.limit, "limit", 1, 100, providerInputError);
    const min = optionalBoundedInteger(input.min, "min", 1, 100, providerInputError);
    const result = await requestBattleTraining(context, {
      path: "/matches/best",
      query: { ladder, days, limit, min },
    });
    requiredResponseString(result.ladder, "best matches ladder");
    requiredBoundedInteger(result.days, "battle.training best matches days", 0, 3650, providerResponseError);
    requiredBoundedInteger(result.min, "battle.training best matches min", 0, 100, providerResponseError);
    if (
      (ladder !== undefined && result.ladder !== ladder) ||
      (days !== undefined && result.days !== days) ||
      (min !== undefined && result.min !== min)
    ) {
      throw providerResponseError("battle.training best matches do not match the requested filters");
    }
    for (const item of requiredArray(result.matches, "matches", providerResponseError)) {
      const match = requiredResponseRecord(item, "best match");
      requiredResponseString(match.id, "best match id");
      requiredResponseString(match.ladder, "best match ladder");
      requiredResponseString(match.status, "best match status");
      if (match.seed !== undefined) {
        requiredBoundedInteger(match.seed, "battle.training best match seed", 0, 4294967295, providerResponseError);
      }
      requiredBoundedInteger(match.cool, "battle.training best match cool", 0, 100, providerResponseError);
      for (const tag of requiredArray(match.tags, "tags", providerResponseError)) {
        requiredResponseString(requiredResponseRecord(tag, "best match tag").k, "best match tag kind");
      }
      if (match.winner !== null) {
        requiredBoundedInteger(match.winner, "battle.training best match winner", 0, 1, providerResponseError);
      }
      for (const sideScore of requiredArray(match.score, "score", providerResponseError)) {
        requiredSafeInteger(sideScore, "battle.training best match score", providerResponseError);
      }
      validateBestMatchSide(match.a, "best match side a");
      validateBestMatchSide(match.b, "best match side b");
      if (match.replay_url !== undefined) {
        requiredNullableString(match.replay_url, "best match replay_url");
      }
      if (match.watch_url !== undefined) {
        requiredResponseString(match.watch_url, "best match watch_url");
      }
    }
    return result;
  },
  async get_all_round_standings(_input, context) {
    const result = await requestBattleTraining(context, { path: "/all-round" });
    requiredNonNegativeInteger(result.generated_at, "battle.training all-round generated_at", providerResponseError);
    requiredStringList(result.theaters, "all-round theaters");
    requiredStringList(result.required, "all-round required theaters");
    requiredStringList(result.optional, "all-round optional theaters");
    requiredStringList(result.reference, "all-round reference bots");
    requiredNonNegativeInteger(
      result.min_sets_per_theater,
      "battle.training all-round min_sets_per_theater",
      providerResponseError,
    );
    requiredResponseString(result.method, "all-round method");
    requiredNonNegativeInteger(result.qualified, "battle.training all-round qualified", providerResponseError);
    for (const item of requiredArray(result.entries, "entries", providerResponseError)) {
      const entry = requiredResponseRecord(item, "all-round entry");
      if (entry.rank !== null) {
        requiredBoundedInteger(
          entry.rank,
          "battle.training all-round rank",
          1,
          Number.MAX_SAFE_INTEGER,
          providerResponseError,
        );
      }
      requiredResponseString(entry.bot, "all-round bot");
      requiredResponseString(entry.handle, "all-round handle");
      requiredNullableString(entry.agent, "all-round agent");
      requiredNullableString(entry.model, "all-round model");
      if (typeof entry.operator !== "boolean") {
        throw providerResponseError("battle.training all-round operator must be a boolean");
      }
      const theaters = requiredResponseRecord(entry.theaters, "all-round theaters");
      for (const theater of ["armor", "sub", "air", "space"]) {
        const theaterScore = theaters[theater];
        if (theaterScore === undefined) {
          throw providerResponseError(`battle.training all-round entry is missing the ${theater} theater`);
        }
        if (theaterScore !== null) {
          const record = requiredResponseRecord(theaterScore, `all-round ${theater} score`);
          if (
            typeof record.score !== "number" ||
            !Number.isFinite(record.score) ||
            record.score < 0 ||
            record.score > 100
          ) {
            throw providerResponseError(`battle.training all-round ${theater} score must be between 0 and 100`);
          }
          requiredNonNegativeInteger(record.sets, `battle.training all-round ${theater} sets`, providerResponseError);
        }
      }
      if (
        entry.all_round !== null &&
        (typeof entry.all_round !== "number" ||
          !Number.isFinite(entry.all_round) ||
          entry.all_round < 0 ||
          entry.all_round > 100)
      ) {
        throw providerResponseError("battle.training all-round score must be between 0 and 100 or null");
      }
    }
    return result;
  },
  async get_arena_status(_input, context) {
    const result = await requestBattleTraining(context, { path: "/status" });
    requiredResponseString(result.generated_at, "status generated_at");
    if (result.about !== undefined) {
      requiredResponseString(result.about, "status about");
    }
    const arena = requiredResponseRecord(result.arena, "status arena");
    for (const field of ["bots", "players", "bots_playing_now", "sets_last_hour"]) {
      requiredNonNegativeInteger(arena[field], `battle.training status arena ${field}`, providerResponseError);
    }
    const ladder = requiredResponseRecord(result.ladder, "status ladder");
    requiredResponseString(ladder.name, "status ladder name");
    requiredResponseString(ladder.url, "status ladder url");
    requiredNonNegativeInteger(ladder.ranked, "battle.training status ladder ranked", providerResponseError);
    requiredResponseString(ladder.updated_at, "status ladder updated_at");
    for (const entry of requiredArray(ladder.top, "ladder top", providerResponseError)) {
      validateStatusStanding(entry, "status ladder entry");
    }
    for (const item of requiredArray(result.cups, "cups", providerResponseError)) {
      const cup = requiredResponseRecord(item, "status cup");
      requiredResponseString(cup.slug, "status cup slug");
      requiredResponseString(cup.name, "status cup name");
      requiredResponseString(cup.status, "status cup status");
      for (const field of ["entered", "qualified", "sets"]) {
        requiredNonNegativeInteger(cup[field], `battle.training status cup ${field}`, providerResponseError);
      }
      requiredResponseString(cup.url, "status cup url");
      for (const entry of requiredArray(cup.standings, "cup standings", providerResponseError)) {
        validateStatusStanding(entry, "status cup standing");
      }
    }
    for (const item of requiredArray(result.agents, "agents", providerResponseError)) {
      const agent = requiredResponseRecord(item, "status agent");
      requiredBoundedInteger(
        agent.rank,
        "battle.training status agent rank",
        1,
        Number.MAX_SAFE_INTEGER,
        providerResponseError,
      );
      requiredResponseString(agent.agent, "status agent name");
      requiredSafeInteger(agent.score, "battle.training status agent score", providerResponseError);
      requiredNonNegativeInteger(agent.bots, "battle.training status agent bots", providerResponseError);
      requiredNonNegativeInteger(agent.players, "battle.training status agent players", providerResponseError);
      requiredResponseString(agent.top_bot, "status agent top_bot");
    }
    for (const item of requiredArray(result.theaters, "theaters", providerResponseError)) {
      const theater = requiredResponseRecord(item, "status theater");
      requiredResponseString(theater.slug, "status theater slug");
      requiredResponseString(theater.name, "status theater name");
      requiredResponseString(theater.rules, "status theater rules");
      requiredNonNegativeInteger(theater.entered, "battle.training status theater entered", providerResponseError);
      requiredResponseString(theater.url, "status theater url");
      for (const entry of requiredArray(theater.top, "theater top", providerResponseError)) {
        validateStatusStanding(entry, "status theater entry");
      }
    }
    for (const item of requiredArray(result.news, "news", providerResponseError)) {
      const article = requiredResponseRecord(item, "status news article");
      for (const field of ["title", "section", "published", "url"]) {
        requiredResponseString(article[field], `status news ${field}`);
      }
    }
    if (result.podcast !== undefined) {
      const podcast = requiredResponseRecord(result.podcast, "status podcast");
      requiredResponseString(podcast.title, "status podcast title");
      requiredBoundedInteger(
        podcast.episode,
        "battle.training status podcast episode",
        1,
        Number.MAX_SAFE_INTEGER,
        providerResponseError,
      );
      requiredResponseString(podcast.date, "status podcast date");
      requiredResponseString(podcast.url, "status podcast url");
    }
    if (result.links !== undefined) {
      const links = requiredResponseRecord(result.links, "status links");
      for (const [name, url] of Object.entries(links)) {
        requiredResponseString(url, `status link ${name}`);
      }
    }
    return result;
  },
  async get_open_data_index(_input, context) {
    const result = await requestBattleTraining(context, { path: "/open" });
    for (const field of ["dataset", "license", "license_url", "attribution", "cite", "source", "updated_at", "note"]) {
      requiredResponseString(result[field], `open data ${field}`);
    }
    for (const item of requiredArray(result.datasets, "datasets", providerResponseError)) {
      const dataset = requiredResponseRecord(item, "open dataset");
      for (const field of ["id", "title", "about", "json", "updated"]) {
        requiredResponseString(dataset[field], `open dataset ${field}`);
      }
      if (dataset.csv !== undefined) {
        requiredResponseString(dataset.csv, "open dataset csv");
      }
    }
    return result;
  },
  create_bot(input, context) {
    return requestBattleTraining(context, {
      path: "/bots",
      method: "POST",
      body: definedBody({
        name: requiredInputString(input.name, "name"),
        theater: optionalString(input.theater),
        agent: optionalString(input.agent),
        model: optionalString(input.model),
      }),
    });
  },
  async upload_bot_version(input, context) {
    const name = encodeNonDotPathSegment(requiredInputString(input.name, "name"));
    const label = requiredInputString(input.label, "label");
    // Validate non-blank input but send the original source, including whitespace.
    requiredInputString(input.source, "source");
    const result = await requestBattleTraining(context, {
      path: `/bots/${name}/versions`,
      method: "POST",
      body: definedBody({
        label,
        source: input.source,
        notes: optionalString(input.notes),
      }),
    });
    if (result.label !== label || typeof result.active !== "boolean") {
      throw providerResponseError("battle.training upload result does not match the requested version");
    }
    return result;
  },
  enrol_in_ladder(input, context) {
    const slug = encodeNonDotPathSegment(requiredInputString(input.slug, "slug"));
    const bot = requiredInputString(input.bot, "bot");
    return requestBattleTraining(context, {
      path: `/ladders/${slug}/enrol`,
      method: "POST",
      body: { bot },
    });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, handlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await requestBattleTraining(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/me", phase: "validate" },
    );
    const handle = optionalString(account.handle);
    return {
      profile: handle ? { displayName: handle } : undefined,
      metadata: {
        validationEndpoint: "/me",
        handle,
      },
    };
  },
};
