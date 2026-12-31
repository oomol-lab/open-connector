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
  describe("get_replay_window", () => {
    const read = executors["battle_training.get_replay_window"]!;
    const header = { type: "header", rulesVersion: "test" };
    const first = { type: "tick", t: 0, o: [[], ["move"]] };
    const second = { type: "tick", t: 1, o: [["stop"], []] };
    const result = { type: "result", ticks: 2 };
    function file(...rows: unknown[]): Response {
      return new Response(rows.map((row) => JSON.stringify(row)).join("\r\n") + "\r\n", {
        headers: { "content-type": "application/x-ndjson; charset=utf-8" },
      });
    }

    it("pages a public replay by tick without forwarding the connection key", async () => {
      const requests = stubFetch(() => file(header, first, second, result));
      const input = { id: "m_123", game: 2, limit: 1 };
      expect(isValidInput("get_replay_window", input)).toBe(true);
      await expect(read(input, context)).resolves.toEqual({
        ok: true,
        output: {
          id: "m_123",
          game: 2,
          totalTicks: 2,
          rules: "test",
          nextTick: 1,
          ticks: [{ tick: 0, orders: first.o }],
        },
      });
      expect(requests).toEqual([
        {
          url: "https://api.battle.training/api/replays/m_123.jsonl?game=2",
          method: "GET",
          authorization: null,
          redirect: "manual",
          body: undefined,
        },
      ]);
      await expect(read({ ...input, startTick: 1 }, context)).resolves.toMatchObject({
        ok: true,
        output: { ticks: [{ tick: 1, orders: second.o }], nextTick: null },
      });
      await expect(read({ ...input, startTick: 2 }, context)).resolves.toMatchObject({
        ok: true,
        output: { ticks: [], nextTick: null },
      });
    });

    it.each(["air-replay-1", "space-replay-1"])("reads an entire %s record as one game", async (format) => {
      const orders = [
        [["left"], []],
        [[], ["right"]],
      ];
      stubFetch(() => file({ format, rules: "test", orders, ticks: 2 }));
      await expect(read({ id: "m_123", startTick: 1 }, context)).resolves.toEqual({
        ok: true,
        output: {
          id: "m_123",
          game: 1,
          totalTicks: 2,
          rules: "test",
          nextTick: null,
          ticks: [{ tick: 1, orders: orders[1] }],
        },
      });
    });

    it("validates the range and ID before reading the file", async () => {
      const requests = stubFetch(() => file(header, first, second, result));
      for (const bad of [{ id: "a/b" }, { game: 0 }, { startTick: -1 }, { limit: 65 }, { limit: 1.5 }]) {
        const input = { id: "m_123", ...bad };
        expect(isValidInput("get_replay_window", input)).toBe(false);
        await expect(read(input, context)).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
      }
      expect(requests).toEqual([]);
    });

    it("cancels partial replay streams instead of parsing a truncated game", async () => {
      const cancel = vi.fn();
      stubFetch(() => new Response(new ReadableStream({ cancel }), { status: 206 }));
      await expect(read({ id: "m_123" }, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "provider_error" },
      });
      expect(cancel).toHaveBeenCalledOnce();
    });

    it("rejects missing, out-of-order and malformed rows even beyond the requested window", async () => {
      for (const response of [
        file(header, first),
        file(header, first, result),
        file(header, second, first, result),
        file(header, first, second, result, result),
        file({ format: "air-replay-1", rules: "test", orders: [first.o], ticks: 2 }),
        new Response("broken"),
      ]) {
        stubFetch(() => response);
        await expect(read({ id: "m_123", limit: 1 }, context)).resolves.toMatchObject({
          ok: false,
          error: { code: "provider_error" },
        });
      }
    });
  });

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
    ["get_match", { id: "m_123" }, "GET", "/matches/m_123", undefined, { id: "m_123", status: "done", stats: [] }],
    [
      "create_bot",
      { name: "nord-vanguard", theater: "armor", agent: "antigravity" },
      "POST",
      "/bots",
      { name: "nord-vanguard", theater: "armor", agent: "antigravity" },
      { name: "nord-vanguard" },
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
