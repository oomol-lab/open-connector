import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { supabirdActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "sb_test_key",
  values: {},
  profile: { accountId: "supabird", displayName: "SupaBird", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const run = (name: string, input: Record<string, unknown> = {}) => executors[`supabird.${name}`]!(input, context);
const apiError = (status: number, error: string, extra: Record<string, unknown> = {}, headers?: HeadersInit) =>
  Response.json({ error, message: `${error}.`, ...extra }, { status, headers });

function mockApi(...responses: Response[]) {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responses.shift()!);
  vi.stubGlobal("fetch", fetcher);
  return () =>
    fetcher.mock.calls.map(([url, init]) => ({
      method: init?.method,
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      redirect: init?.redirect,
    }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("supabird", () => {
  it("validates the key with /v1/me and reports a refused key as a form error", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sb_test_key", values: {} },
        { fetcher: async () => Response.json({ name: null, x_username: "ada" }) },
      ),
    ).resolves.toMatchObject({ profile: { displayName: "ada" } });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "wrong", values: {} },
        { fetcher: async () => apiError(401, "invalid_api_key") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "invalid_api_key." });
  });

  it("sends each read, draft, schedule, and unschedule to its endpoint", async () => {
    const calls = mockApi(...Array.from({ length: 8 }, () => Response.json({ data: [] })));

    const results = [
      await run("list_social_sets"),
      await run("list_published_posts", { social_set: "My brand", limit: 25, cursor: "abc" }),
      await run("get_post", { id: "a/b" }),
      await run("create_draft", { text: "Hello", networks: ["x"] }),
      await run("schedule_post", { thread: ["One", "Two"], scheduled_at: "2030-01-01T09:00:00Z" }),
      await run("schedule_draft", { id: "d1", next_slot: true }),
      await run("unschedule_post", { id: "p1" }),
      await run("get_job", { job_id: "job_1" }),
    ];
    expect(results).toEqual(results.map(() => ({ ok: true, output: { data: [] } })));

    const base = "https://api.supabird.io/v1";
    expect(calls().map(({ method, url, body }) => [method, url, body])).toEqual([
      ["GET", `${base}/social-sets`, undefined],
      ["GET", `${base}/posts/published?social_set=My+brand&limit=25&cursor=abc`, undefined],
      ["GET", `${base}/posts/a%2Fb`, undefined],
      ["POST", `${base}/drafts`, { text: "Hello", networks: ["x"] }],
      ["POST", `${base}/posts`, { thread: ["One", "Two"], scheduled_at: "2030-01-01T09:00:00Z" }],
      ["POST", `${base}/posts/d1/schedule`, { next_slot: true }],
      ["DELETE", `${base}/posts/p1`, undefined],
      ["GET", `${base}/jobs/job_1`, undefined],
    ]);
    expect(calls().every((call) => call.authorization === "Bearer sb_test_key" && call.redirect === "manual")).toBe(
      true,
    );
  });

  it("never schedules without exactly one time and one kind of content", async () => {
    const calls = mockApi();
    for (const input of [{ text: "Hi" }, { text: "Hi", next_slot: true, scheduled_at: "2030-01-01T09:00:00Z" }]) {
      await expect(run("schedule_post", input)).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    }
    await expect(run("schedule_draft", { id: "d1" })).resolves.toMatchObject({ ok: false });
    await expect(run("create_draft", { text: "Hi", thread: ["Hi"] })).resolves.toMatchObject({ ok: false });
    expect(calls()).toEqual([]);

    const schedulePost = supabirdActions.find((action) => action.name === "schedule_post")!;
    expect(validateActionInput(schedulePost, { text: "Hi", next_slot: true }).valid).toBe(true);
    expect(validateActionInput(schedulePost, { text: "Hi" }).valid).toBe(false);
    expect(validateActionInput(schedulePost, { text: "Hi", post_now: true, next_slot: true }).valid).toBe(false);
  });

  it("asks for TikTok settings before scheduling a TikTok post", async () => {
    const calls = mockApi();
    for (const [name, input] of [
      ["schedule_post", { text: "Hi", next_slot: true, networks: ["tiktok"] }],
      ["schedule_draft", { id: "d1", next_slot: true, networks: ["x", "tiktok"] }],
    ] as const) {
      await expect(run(name, input)).resolves.toMatchObject({
        error: { code: "invalid_input", message: expect.stringContaining("music_consent") },
      });
    }
    expect(calls()).toEqual([]);
  });

  it("links each scheduling action to get_job", () => {
    const lifecycles = supabirdActions
      .filter((action) => action.asyncLifecycle)
      .map((action) => [action.name, action.asyncLifecycle]);
    expect(lifecycles).toEqual(
      ["schedule_post", "schedule_draft"].map((name) => [
        name,
        { startActionId: `supabird.${name}`, statusActionId: "supabird.get_job" },
      ]),
    );
  });

  it("returns a 202 job as the result", async () => {
    mockApi(Response.json({ job_id: "job_1", status: "running" }, { status: 202 }));
    await expect(run("schedule_post", { text: "Hi", next_slot: true })).resolves.toEqual({
      ok: true,
      output: { job_id: "job_1", status: "running" },
    });
  });

  it("maps a refused key, a missing plan, a rate limit, and a missing social set", async () => {
    mockApi(
      apiError(401, "invalid_api_key"),
      apiError(402, "plan_required"),
      apiError(429, "rate_limited", {}, { "retry-after": "42" }),
      apiError(409, "social_set_required", { social_sets: [{ name: "Personal" }, { name: "Company" }] }),
    );
    await expect(run("get_account")).resolves.toMatchObject({ error: { code: "authorization_failed" } });
    await expect(run("get_account")).resolves.toMatchObject({
      error: { code: "insufficient_credit", message: expect.stringContaining("Pro or trial account") },
    });
    await expect(run("get_account")).resolves.toMatchObject({
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 42 } } },
    });
    await expect(run("create_draft", { text: "Hi" })).resolves.toMatchObject({
      error: { code: "invalid_input", message: expect.stringContaining("one of: Personal, Company.") },
    });
  });

  it("says where to look when a write may have gone through", async () => {
    mockApi(apiError(503, "unavailable"), apiError(503, "unavailable"));
    await expect(run("schedule_post", { text: "Hi", next_slot: true })).resolves.toMatchObject({
      error: { code: "provider_error", message: expect.stringContaining("check list_scheduled_posts") },
    });
    await expect(run("unschedule_post", { id: "p1" })).resolves.toMatchObject({
      error: {
        code: "provider_error",
        message: expect.stringContaining("may still have cancelled it; check get_post"),
      },
    });
  });
});
