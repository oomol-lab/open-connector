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
});
