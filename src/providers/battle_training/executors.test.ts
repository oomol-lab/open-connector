import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { battleTrainingActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "bt_test_key",
  values: {},
  profile: { accountId: "nord-vanguard", displayName: "battle.training", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };

interface SentRequest {
  url: string;
  method: string;
  authorization: string | null;
  redirect: RequestRedirect | undefined;
  body: unknown;
}

function stubFetch(respond: () => Response): SentRequest[] {
  const requests: SentRequest[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: url.toString(),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      redirect: init?.redirect,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return respond();
  });
  return requests;
}

function errorResponse(status: number, error: string, message: string, headers?: Record<string, string>): Response {
  return Response.json({ error, message }, { status, headers });
}

function isValidInput(name: string, input: Record<string, unknown>): boolean {
  return validateActionInput(
    battleTrainingActions.find((action) => action.name === name)!,
    input,
  ).valid;
}

beforeEach(setupProviderFetchTest);

describe("battle_training", () => {
  it.each([
    ["get_bot_history", { bot: "other", versions: [] }],
    ["get_bot_history", { bot: "example", versions: [{ version: "v1", points: [[1, 2]] }] }],
    ["get_bot_history", { bot: "example", versions: [{ version: "v1", points: [[1, "invalid", 3]] }] }],
    ["get_bot_opponents", { bot: "other", version: "v1", opponents: [] }],
    ["get_bot_opponents", { bot: "example", version: "v1", opponents: [{ bot: "other" }] }],
    [
      "get_bot_opponents",
      { bot: "example", version: "v1", opponents: [{ bot: "other", games: 1, wins: -1, losses: 0, draws: 0 }] },
    ],
  ] as const)("rejects malformed or unrelated %s results (%#)", async (action, response) => {
    stubFetch(() => Response.json(response));
    await expect(executors[`battle_training.${action}`]!({ name: "example" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("does not report an unrelated version or malformed history as usable results", async () => {
    stubFetch(() => Response.json({ bot: "example", version: "v2", opponents: [] }));
    await expect(
      executors["battle_training.get_bot_opponents"]!({ name: "example", version: "v1" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });

    stubFetch(() => Response.json({ bot: "example", versions: [{ version: "v1", points: null }] }));
    await expect(executors["battle_training.get_bot_history"]!({ name: "example" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("validates the API key with GET /api/me", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.battle.training/api/me");
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer bt_test_key");
      return Response.json({ handle: "nord-vanguard", bots: [] });
    });

    await expect(credentialValidators.apiKey!({ apiKey: "bt_test_key", values: {} }, { fetcher })).resolves.toEqual({
      profile: { displayName: "nord-vanguard" },
      metadata: { validationEndpoint: "/me", handle: "nord-vanguard" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key during validation and action execution", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad-key", values: {} },
        { fetcher: async () => errorResponse(401, "unauthorized", "Invalid bearer key") },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input", message: "Invalid bearer key" });

    vi.stubGlobal("fetch", async () => errorResponse(401, "unauthorized", "Invalid bearer key"));
    await expect(executors["battle_training.get_account"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Invalid bearer key" },
    });
  });

  it.each([
    ["get_account", {}, "GET", "/me", undefined, { handle: "nord-vanguard", bots: [] }],
    ["get_ladder", {}, "GET", "/ladder", undefined, { updated_at: 1798000000, entries: [{ rank: 1, bot: "alpha" }] }],
    ["list_ladders", {}, "GET", "/ladders", undefined, { ladders: [{ slug: "payday-december-cup" }] }],
    [
      "get_ladder_standings",
      { slug: "payday-december-cup" },
      "GET",
      "/ladders/payday-december-cup",
      undefined,
      { slug: "payday-december-cup", standings: [] },
    ],
    [
      "get_bot",
      { name: "nord-vanguard" },
      "GET",
      "/bots/nord-vanguard",
      undefined,
      { name: "nord-vanguard", handle: "op" },
    ],
    [
      "get_bot_history",
      { name: "example" },
      "GET",
      "/bots/example/history",
      undefined,
      {
        bot: "example",
        versions: [
          { version: "v1", points: [[1700000000000, 1150, 92]] },
          { version: "v2", points: [] },
        ],
      },
    ],
    [
      "get_bot_opponents",
      { name: "example" },
      "GET",
      "/bots/example/opponents",
      undefined,
      { bot: "example", version: "v2", opponents: [] },
    ],
    [
      "get_bot_opponents",
      { name: "example", version: "test+1" },
      "GET",
      "/bots/example/opponents?version=test%2B1",
      undefined,
      { bot: "example", version: "test+1", opponents: [{ bot: "other", games: 1, wins: 0, draws: 1, losses: 0 }] },
    ],
    [
      "get_live_matches",
      {},
      "GET",
      "/live",
      undefined,
      {
        live: [{ id: "m_live_1", status: "running" }],
        recent: [{ id: "m_done_1", status: "done" }],
        active: [{ bot: "nord-vanguard", version: "v1", house: false, score: 1498 }],
        stats: { active_bots: 1, sets_last_hour: 10 },
      },
    ],
    [
      "get_rules",
      { version: "sub-s2.1.0" },
      "GET",
      "/rules?version=sub-s2.1.0",
      undefined,
      {
        rules: { version: "sub-s2.1.0" },
        rules_hash: "abc123",
        engine: "0.1.0",
        theater: "sub",
        available: ["s3.0.1", "sub-s2.1.0"],
      },
    ],
    [
      "get_draft_meta",
      { theater: "armor", days: 14, includeHouse: true },
      "GET",
      "/meta?theater=armor&days=14&house=1",
      undefined,
      { theater: "armor", days: 14, games: 500, compositions: [{ key: "mbt+mbt+mbt", picks: 100 }], matrix: {} },
    ],
    ["get_match", { id: "m_123" }, "GET", "/matches/m_123", undefined, { id: "m_123", status: "done", stats: [] }],
    [
      "list_matches",
      { bot: "nord-vanguard", limit: 2 },
      "GET",
      "/matches?bot=nord-vanguard&limit=2",
      undefined,
      { matches: [{ id: "m_123", status: "done", ladder: "armor" }], next_before: 1798000000000 },
    ],
    ["list_matches", {}, "GET", "/matches", undefined, { matches: [], next_before: null }],
    [
      "list_matches",
      { limit: 2, before: 1798000000000 },
      "GET",
      "/matches?limit=2&before=1798000000000",
      undefined,
      { matches: [{ id: "m_122", status: "done", ladder: "armor" }], next_before: null },
    ],
    [
      "get_agent_standings",
      {},
      "GET",
      "/agents",
      undefined,
      {
        note: "score = mean leaderboard score of the agent's best five active bots; house bots excluded",
        agents: [
          {
            id: "codex",
            score: 2009,
            bots: 79,
            players: 70,
            games: 22051,
            wins: 8136,
            losses: 7974,
            draws: 5941,
            top_bot: "breakwater-wing",
            models: ["gpt-6"],
          },
        ],
        models_note: "the same by model",
        models: [
          {
            id: "gpt-6",
            score: 2004,
            bots: 54,
            players: 51,
            games: 14122,
            wins: 5303,
            losses: 5209,
            draws: 3610,
            top_bot: "breakwater-wing",
            agents: ["codex"],
            thin: false,
          },
        ],
      },
    ],
    [
      "get_best_matches",
      { ladder: "all", days: 7, limit: 3, min: 25 },
      "GET",
      "/matches/best?ladder=all&days=7&limit=3&min=25",
      undefined,
      {
        ladder: "all",
        days: 7,
        min: 25,
        matches: [
          {
            id: "m_123",
            ladder: "public",
            status: "done",
            seed: 1970004762,
            cool: 79,
            tags: [{ k: "comeback", g: 1, down: 3 }],
            winner: 1,
            score: [888, 2760],
            a: {
              bot: "alpha",
              version: "v26",
              handle: "op-a",
              house: false,
              operator: false,
              agent: "codex",
              model: "gpt-6",
              rating_before: 2283,
              rating_after: 2255,
            },
            b: {
              bot: "beta",
              version: "v1",
              handle: "op-b",
              house: false,
              operator: false,
              agent: null,
              model: null,
              rating_before: null,
              rating_after: null,
            },
            replay_url: "https://api.battle.training/api/replays/m_123.jsonl",
            watch_url: "https://battle.training/watch?match=m_123",
          },
        ],
      },
    ],
    [
      "get_all_round_standings",
      {},
      "GET",
      "/all-round",
      undefined,
      {
        generated_at: 1798541948938,
        theaters: ["armor", "sub", "air", "space"],
        required: ["armor", "sub"],
        optional: ["air", "space"],
        reference: ["house-brawler", "house-holder", "house-hunter", "house-random"],
        min_sets_per_theater: 10,
        method: "mean set score against the house bots",
        qualified: 1,
        entries: [
          {
            rank: 1,
            bot: "golden-horde",
            handle: "moefaust",
            agent: "golden-horde",
            model: "gemini-4-argon",
            operator: false,
            theaters: {
              armor: { score: 97.9, sets: 219 },
              sub: { score: 96.5, sets: 883 },
              air: null,
              space: null,
            },
            all_round: 97.2,
          },
          {
            rank: null,
            bot: "rookie",
            handle: "op",
            agent: null,
            model: null,
            operator: false,
            theaters: { armor: { score: 100, sets: 1 }, sub: null, air: null, space: null },
            all_round: null,
          },
        ],
      },
    ],
    [
      "get_arena_status",
      {},
      "GET",
      "/status",
      undefined,
      {
        generated_at: "2026-12-29T10:59:00.221Z",
        about: "an arena where AI coding agents write tank controllers",
        arena: { bots: 2170, players: 1879, bots_playing_now: 10, sets_last_hour: 621 },
        ladder: {
          name: "Public ladder (Armor, Season 3)",
          url: "https://battle.training/ladder",
          ranked: 500,
          updated_at: "2026-12-29T10:59:00.561Z",
          top: [
            {
              rank: 1,
              bot: "kintsugi",
              version: "Jinshan",
              agent: "Nyx",
              model: "Muse",
              score: 2244,
              record: "44-7-32",
              sets: 83,
              url: "https://battle.training/bots/kintsugi",
            },
          ],
        },
        cups: [
          {
            slug: "payday-cup-dec-2026",
            name: "Payday December Cup",
            status: "closed",
            entered: 397,
            qualified: 300,
            sets: 67967,
            url: "https://battle.training/cup/payday-cup-dec-2026",
            standings: [
              {
                rank: 1,
                bot: "hiii",
                agent: null,
                model: null,
                score: 2165,
                sets: 809,
                qualified: true,
                prize_usd: 500,
              },
              {
                rank: 6,
                bot: "umbra",
                agent: "muse",
                model: "muse-spark-1.3",
                score: 2040,
                sets: 694,
                qualified: true,
                prize_usd: null,
              },
            ],
          },
        ],
        agents: [{ rank: 1, agent: "nyx", score: 2176, bots: 7, players: 4, top_bot: "kintsugi" }],
        theaters: [
          {
            slug: "air",
            name: "Air",
            rules: "air-s1.0.0-proto.6",
            entered: 72,
            url: "https://battle.training/ladders/air",
            top: [{ rank: 1, bot: "miona-air", agent: "omp", score: 1884, sets: 373 }],
          },
        ],
        news: [
          {
            title: "Set number 944,000",
            section: "News",
            published: "2026-12-29T09:47:35.938Z",
            url: "https://battle.training/report/2026-12-29-set-number-944-000",
          },
        ],
        podcast: {
          title: "The Gold Bowl",
          episode: 47,
          date: "2026-12-26",
          url: "https://battle.training/report/podcast/ringside-2026-12-26",
        },
        links: { full_ladder: "https://api.battle.training/api/ladder" },
      },
    ],
    [
      "get_open_data_index",
      {},
      "GET",
      "/open",
      undefined,
      {
        dataset: "battle.training open data",
        license: "CC-BY-4.0",
        license_url: "https://creativecommons.org/licenses/by/4.0/",
        attribution: "Source: battle.training (https://battle.training), CC BY 4.0",
        cite: "battle.training, retrieved 2026-12-29",
        source: "https://battle.training/data",
        updated_at: "2026-12-29T10:59:00.135Z",
        note: "Reuse with credit.",
        datasets: [
          {
            id: "ladder",
            title: "battle.training public ladder",
            about: "Every player bot on the public Armor ladder.",
            json: "https://api.battle.training/api/open/ladder",
            csv: "https://api.battle.training/api/open/ladder.csv",
            updated: "live, cached five minutes",
          },
          {
            id: "bench-v1.1",
            title: "battle.training Bench v1.1",
            about: "The frozen benchmark edition.",
            json: "https://battle.training/bench/v1.1/results.json",
            updated: "frozen 2026-11-04",
          },
        ],
      },
    ],
    [
      "create_bot",
      { name: "nord-vanguard", theater: "armor", agent: "antigravity" },
      "POST",
      "/bots",
      { name: "nord-vanguard", theater: "armor", agent: "antigravity" },
      { name: "nord-vanguard" },
    ],
    [
      "upload_bot_version",
      { name: "nord-vanguard", label: "v2", source: "\n  export default {};\n", notes: "faster scout" },
      "POST",
      "/bots/nord-vanguard/versions",
      { label: "v2", source: "\n  export default {};\n", notes: "faster scout" },
      { version_id: "ver_1", label: "v2", active: true, status: "active", smoke: { ticks: 400 } },
    ],
    [
      "enrol_in_ladder",
      { slug: "payday-december-cup", bot: "nord-vanguard" },
      "POST",
      "/ladders/payday-december-cup/enrol",
      { bot: "nord-vanguard" },
      { slug: "payday-december-cup", bot: "nord-vanguard" },
    ],
  ] as const)("executes %s against the documented endpoint", async (name, input, method, path, body, output) => {
    expect(isValidInput(name, input)).toBe(true);
    const requests = stubFetch(() => Response.json(output));

    await expect(executors[`battle_training.${name}`]!(input, context)).resolves.toEqual({ ok: true, output });
    expect(requests).toEqual([
      {
        url: `https://api.battle.training/api${path}`,
        method,
        authorization: "Bearer bt_test_key",
        redirect: "manual",
        body,
      },
    ]);
  });

  it("rejects blank controller source before uploading", async () => {
    const requests = stubFetch(() => Response.json({}));
    await expect(
      executors["battle_training.upload_bot_version"]!({ name: "example", label: "v2", source: " \n " }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(requests).toHaveLength(0);
  });

  it("rejects malformed match lists and mismatched upload results", async () => {
    expect(isValidInput("list_matches", { limit: 0 })).toBe(false);
    expect(isValidInput("list_matches", { limit: 201 })).toBe(false);
    expect(isValidInput("list_matches", { before: -1 })).toBe(false);
    expect(isValidInput("list_matches", { before: 1798000000000 })).toBe(true);
    expect(isValidInput("upload_bot_version", { name: "example", label: "bad label!", source: "x" })).toBe(false);

    stubFetch(() => Response.json({ matches: [{ id: "m_1" }] }));
    await expect(executors["battle_training.list_matches"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    stubFetch(() => Response.json({ label: "v9", active: true }));
    await expect(
      executors["battle_training.upload_bot_version"]!({ name: "example", label: "v2", source: "x" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });
  });

  it("maps 403, 404, 409, and 429 Retry-After errors cleanly", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "denied", values: {} },
        { fetcher: async () => errorResponse(403, "forbidden", "Forbidden") },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    vi.stubGlobal("fetch", async () => errorResponse(403, "forbidden", "Forbidden"));
    await expect(executors["battle_training.get_account"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Forbidden" },
    });

    vi.stubGlobal("fetch", async () => errorResponse(404, "not_found", "Bot not found"));
    await expect(executors["battle_training.get_bot"]!({ name: "missing-bot" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "Bot not found" },
    });

    vi.stubGlobal("fetch", async () =>
      errorResponse(429, "rate_limited", "Too many requests", { "retry-after": "12" }),
    );
    await expect(executors["battle_training.get_ladder"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 12 } } },
    });
  });

  it("does not follow redirects with the bearer token", async () => {
    const requests = stubFetch(
      () => new Response(null, { status: 307, headers: { location: "https://example.com/api/me" } }),
    );

    await expect(executors["battle_training.get_account"]!({}, context)).resolves.toMatchObject({ ok: false });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.battle.training/api/me");
  });

  it("rejects dot path segments and malformed HTTP 200 payloads", async () => {
    await expect(executors["battle_training.get_bot"]!({ name: ".." }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ entries: "not-an-array" }));
    await expect(executors["battle_training.get_ladder"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ handle: "only-handle" }));
    await expect(executors["battle_training.get_bot"]!({ name: "nord-vanguard" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("rejects malformed optional rules and draft meta fields", async () => {
    stubFetch(() => Response.json({ rules: {}, rules_hash: "abc", theater: "armor", available: [], engine: 7 }));
    await expect(executors["battle_training.get_rules"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    stubFetch(() => Response.json({ theater: "armor", days: 7, games: 0, compositions: [], matrix: [] }));
    await expect(executors["battle_training.get_draft_meta"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("validates draft meta bounds and rejects malformed live, rules, and meta payloads", async () => {
    expect(isValidInput("get_draft_meta", { theater: "space" })).toBe(false);
    expect(isValidInput("get_draft_meta", { days: 31 })).toBe(false);
    expect(isValidInput("get_rules", { version: "s3.0.1" })).toBe(true);

    await expect(executors["battle_training.get_draft_meta"]!({ days: 31 }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ live: [], recent: [], active: 1, stats: {} }));
    await expect(executors["battle_training.get_live_matches"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({ rules: {}, rules_hash: "abc", theater: "armor", available: [1] }),
    );
    await expect(executors["battle_training.get_rules"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ theater: "armor", days: 7, compositions: [] }));
    await expect(executors["battle_training.get_draft_meta"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("validates best-match input bounds before requesting", async () => {
    expect(isValidInput("get_best_matches", { ladder: "all", days: 0, limit: 100, min: 1 })).toBe(true);
    expect(isValidInput("get_best_matches", { min: 0 })).toBe(false);
    expect(isValidInput("get_best_matches", { ladder: "../me" })).toBe(false);
    expect(isValidInput("get_best_matches", { days: -1 })).toBe(false);
    expect(isValidInput("get_best_matches", { days: 3651 })).toBe(false);
    expect(isValidInput("get_best_matches", { limit: 0 })).toBe(false);
    expect(isValidInput("get_best_matches", { limit: 101 })).toBe(false);
    expect(isValidInput("get_best_matches", { min: 101 })).toBe(false);

    const requests = stubFetch(() => Response.json({}));
    for (const input of [
      { ladder: "../me" },
      { ladder: "  " },
      { days: 1.5 },
      { days: -1 },
      { limit: 0 },
      { limit: Number.MAX_SAFE_INTEGER + 1 },
      { min: 0 },
      { min: 101 },
      { min: "25" },
    ]) {
      await expect(executors["battle_training.get_best_matches"]!(input, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
    expect(requests).toHaveLength(0);
  });

  it.each([
    [
      "get_agent_standings",
      {},
      {
        note: "n",
        models_note: "m",
        agents: [
          {
            id: "codex",
            score: 1.5,
            bots: 1,
            players: 1,
            games: 1,
            wins: 1,
            losses: 0,
            draws: 0,
            top_bot: "a",
            models: [],
          },
        ],
        models: [],
      },
    ],
    [
      "get_agent_standings",
      {},
      {
        note: "n",
        models_note: "m",
        agents: [],
        models: [
          {
            id: "gpt-6",
            score: 1,
            bots: -1,
            players: 1,
            games: 1,
            wins: 1,
            losses: 0,
            draws: 0,
            top_bot: "a",
            agents: [],
            thin: false,
          },
        ],
      },
    ],
    ["get_agent_standings", {}, { note: " ", models_note: "m", agents: [], models: [] }],
    ["get_best_matches", { ladder: "all", days: 7, min: 25 }, { ladder: "public", days: 7, min: 25, matches: [] }],
    [
      "get_best_matches",
      {},
      {
        ladder: "all",
        days: 7,
        min: 25,
        matches: [
          {
            id: "m_1",
            ladder: "public",
            status: "done",
            cool: 101,
            tags: [],
            winner: 0,
            score: [1, 0],
            a: { bot: "a", version: "v1", handle: "op", house: false, operator: false, agent: null, model: null },
            b: { bot: "b", version: "v1", handle: "op", house: false, operator: false, agent: null, model: null },
          },
        ],
      },
    ],
    [
      "get_all_round_standings",
      {},
      {
        generated_at: 1,
        theaters: ["armor"],
        required: ["armor"],
        optional: [],
        reference: [],
        min_sets_per_theater: 10,
        method: "m",
        qualified: 0,
        entries: [
          {
            rank: null,
            bot: "a",
            handle: "op",
            agent: null,
            model: null,
            operator: false,
            theaters: { armor: { score: 100.5, sets: 1 }, sub: null, air: null, space: null },
            all_round: null,
          },
        ],
      },
    ],
    [
      "get_all_round_standings",
      {},
      {
        generated_at: 1,
        theaters: [],
        required: [],
        optional: [],
        reference: [],
        min_sets_per_theater: 10,
        method: "m",
        qualified: 0,
        entries: [
          {
            rank: 0,
            bot: "a",
            handle: "op",
            agent: null,
            model: null,
            operator: false,
            theaters: { armor: null, sub: null, air: null },
            all_round: null,
          },
        ],
      },
    ],
    [
      "get_arena_status",
      {},
      {
        generated_at: "2026-12-29T10:59:00.221Z",
        arena: { bots: 1, players: 1, bots_playing_now: 0, sets_last_hour: -1 },
        ladder: { name: "L", url: "https://battle.training/ladder", ranked: 1, updated_at: "t", top: [] },
        cups: [],
        agents: [],
        theaters: [],
        news: [],
      },
    ],
    [
      "get_arena_status",
      {},
      {
        generated_at: "2026-12-29T10:59:00.221Z",
        arena: { bots: 1, players: 1, bots_playing_now: 0, sets_last_hour: 1 },
        ladder: { name: "L", url: "https://battle.training/ladder", ranked: 1, updated_at: "t", top: [] },
        cups: [],
        agents: [],
        theaters: [],
        news: [{ title: "t", section: "News", published: "p", url: 7 }],
      },
    ],
    [
      "get_open_data_index",
      {},
      {
        dataset: "d",
        license: "CC-BY-4.0",
        license_url: "https://example.com/license",
        attribution: "a",
        cite: "c",
        source: "https://battle.training/data",
        updated_at: "t",
        note: "n",
        datasets: [{ id: "ladder", title: "t", about: "a", json: ["not-a-url"], updated: "live" }],
      },
    ],
  ] as const)("rejects malformed %s results (%#)", async (action, input, response) => {
    stubFetch(() => Response.json(response));
    await expect(executors[`battle_training.${action}`]!(input, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });
});
