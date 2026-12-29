import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalInteger, optionalRecord, optionalString, positiveInteger, requiredArray } from "../../core/cast.ts";
import { createJsonRequestError, definedBody, objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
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

function requiredCounter(value: unknown, label: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw providerResponseError(`battle.training ${label} must be a non-negative integer`);
  }
}

function requiredScore(value: unknown, label: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw providerResponseError(`battle.training ${label} must be an integer`);
  }
}

function requiredBoundedInteger(value: unknown, label: string, minimum: number, maximum: number): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw providerResponseError(`battle.training ${label} must be an integer between ${minimum} and ${maximum}`);
  }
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
  requiredScore(entry.score, `${label} score`);
  for (const field of ["bots", "players", "games", "wins", "losses", "draws"]) {
    requiredCounter(entry[field], `${label} ${field}`);
  }
  requiredResponseString(entry.top_bot, `${label} top_bot`);
  requiredStringList(entry[listField], `${label} ${listField}`);
  if (listField === "agents" && typeof entry.thin !== "boolean") {
    throw providerResponseError("battle.training model standing thin must be a boolean");
  }
}

function validateStatusStanding(value: unknown, label: string): void {
  const entry = requiredResponseRecord(value, label);
  requiredBoundedInteger(entry.rank, `${label} rank`, 1, Number.MAX_SAFE_INTEGER);
  requiredResponseString(entry.bot, `${label} bot`);
  requiredNullableString(entry.agent, `${label} agent`);
  if (entry.model !== undefined) {
    requiredNullableString(entry.model, `${label} model`);
  }
  requiredScore(entry.score, `${label} score`);
  requiredCounter(entry.sets, `${label} sets`);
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
      requiredScore(side[field], `${label} ${field}`);
    }
  }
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
    const boundedInput = (value: unknown, field: string, minimum: number, maximum: number) => {
      if (value === undefined) {
        return undefined;
      }
      const parsed = optionalInteger(value);
      if (parsed === undefined || !Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw providerInputError(`${field} must be an integer between ${minimum} and ${maximum}`);
      }
      return parsed;
    };
    const days = boundedInput(input.days, "days", 0, 3650);
    const limit = boundedInput(input.limit, "limit", 1, 100);
    const min = boundedInput(input.min, "min", 0, 100);
    const result = await requestBattleTraining(context, {
      path: "/matches/best",
      query: { ladder, days, limit, min },
    });
    requiredResponseString(result.ladder, "best matches ladder");
    requiredBoundedInteger(result.days, "best matches days", 0, 3650);
    requiredBoundedInteger(result.min, "best matches min", 0, 100);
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
        requiredBoundedInteger(match.seed, "best match seed", 0, 4294967295);
      }
      requiredBoundedInteger(match.cool, "best match cool", 0, 100);
      for (const tag of requiredArray(match.tags, "tags", providerResponseError)) {
        requiredResponseString(requiredResponseRecord(tag, "best match tag").k, "best match tag kind");
      }
      if (match.winner !== null) {
        requiredBoundedInteger(match.winner, "best match winner", 0, 1);
      }
      for (const sideScore of requiredArray(match.score, "score", providerResponseError)) {
        requiredScore(sideScore, "best match score");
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
    requiredCounter(result.generated_at, "all-round generated_at");
    requiredStringList(result.theaters, "all-round theaters");
    requiredStringList(result.required, "all-round required theaters");
    requiredStringList(result.optional, "all-round optional theaters");
    requiredStringList(result.reference, "all-round reference bots");
    requiredCounter(result.min_sets_per_theater, "all-round min_sets_per_theater");
    requiredResponseString(result.method, "all-round method");
    requiredCounter(result.qualified, "all-round qualified");
    for (const item of requiredArray(result.entries, "entries", providerResponseError)) {
      const entry = requiredResponseRecord(item, "all-round entry");
      if (entry.rank !== null) {
        requiredBoundedInteger(entry.rank, "all-round rank", 1, Number.MAX_SAFE_INTEGER);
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
          requiredCounter(record.sets, `all-round ${theater} sets`);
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
      requiredCounter(arena[field], `status arena ${field}`);
    }
    const ladder = requiredResponseRecord(result.ladder, "status ladder");
    requiredResponseString(ladder.name, "status ladder name");
    requiredResponseString(ladder.url, "status ladder url");
    requiredCounter(ladder.ranked, "status ladder ranked");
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
        requiredCounter(cup[field], `status cup ${field}`);
      }
      requiredResponseString(cup.url, "status cup url");
      for (const entry of requiredArray(cup.standings, "cup standings", providerResponseError)) {
        validateStatusStanding(entry, "status cup standing");
      }
    }
    for (const item of requiredArray(result.agents, "agents", providerResponseError)) {
      const agent = requiredResponseRecord(item, "status agent");
      requiredBoundedInteger(agent.rank, "status agent rank", 1, Number.MAX_SAFE_INTEGER);
      requiredResponseString(agent.agent, "status agent name");
      requiredScore(agent.score, "status agent score");
      requiredCounter(agent.bots, "status agent bots");
      requiredCounter(agent.players, "status agent players");
      requiredResponseString(agent.top_bot, "status agent top_bot");
    }
    for (const item of requiredArray(result.theaters, "theaters", providerResponseError)) {
      const theater = requiredResponseRecord(item, "status theater");
      requiredResponseString(theater.slug, "status theater slug");
      requiredResponseString(theater.name, "status theater name");
      requiredResponseString(theater.rules, "status theater rules");
      requiredCounter(theater.entered, "status theater entered");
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
      requiredBoundedInteger(podcast.episode, "status podcast episode", 1, Number.MAX_SAFE_INTEGER);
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
