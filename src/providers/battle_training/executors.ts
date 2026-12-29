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
