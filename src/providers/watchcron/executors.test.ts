import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { watchcronActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const base = "https://watchcron.com/api/v1";
const uuid = "a1b2c3d4-e5f6-4890-abcd-ef1234567890";
const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "watchcron", displayName: "WatchCron project", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const run = (name: string, input: Record<string, unknown> = {}) => executors[`watchcron.${name}`]!(input, context);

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

beforeEach(setupProviderFetchTest);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("watchcron", () => {
  it("validates the key with the smallest list and reports a refused key as a form error", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe(`${base}/checks?per_page=1`);
      return Response.json({ data: [], meta: { pagination: { total: 0 } } });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      profile: { displayName: "WatchCron project" },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "wrong", values: {} },
        { fetcher: async () => Response.json({ error: "Invalid API key" }, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key" });
  });

  it("keeps the paging of lists and unwraps single items", async () => {
    const list = { data: [{ uuid }], meta: { pagination: { total: 1, per_page: 10, current_page: 2, last_page: 2 } } };
    const calls = mockApi(
      Response.json(list),
      Response.json(list),
      Response.json(list),
      Response.json({ data: { uuid } }),
      Response.json({ data: { uuid } }),
      Response.json({ data: { uuid } }),
    );
    await expect(run("list_checks", { tag: "a & b", page: 2 })).resolves.toEqual({ ok: true, output: list });
    await expect(run("list_check_pings", { uuid, per_page: 10 })).resolves.toEqual({ ok: true, output: list });
    await expect(run("list_http_monitor_logs", { uuid })).resolves.toEqual({ ok: true, output: list });
    await expect(run("get_check", { uuid })).resolves.toEqual({ ok: true, output: { uuid } });
    await expect(run("get_http_monitor", { uuid })).resolves.toEqual({ ok: true, output: { uuid } });
    await expect(run("pause_http_monitor", { uuid, paused: false })).resolves.toEqual({ ok: true, output: { uuid } });

    expect(calls().map(({ method, url, body }) => [method, url, body])).toEqual([
      ["GET", `${base}/checks?tag=a+%26+b&page=2`, undefined],
      ["GET", `${base}/checks/${uuid}/pings?per_page=10`, undefined],
      ["GET", `${base}/http-monitors/${uuid}/logs`, undefined],
      ["GET", `${base}/checks/${uuid}`, undefined],
      ["GET", `${base}/http-monitors/${uuid}`, undefined],
      ["PATCH", `${base}/http-monitors/${uuid}/pause`, { paused: false }],
    ]);
    expect(calls().every((call) => call.authorization === "Bearer test-key" && call.redirect === "manual")).toBe(true);
  });

  it("needs the field that belongs to the schedule type", async () => {
    const action = watchcronActions.find((candidate) => candidate.name === "create_check")!;
    const calls = mockApi(Response.json({ data: { uuid } }, { status: 201 }));
    const cron = { name: "Backup", schedule_type: "cron", cron_expression: "0 3 * * *" };
    const incomplete = { name: "Backup", schedule_type: "cron", period_seconds: 300 };

    expect(validateActionInput(action, cron).valid).toBe(true);
    expect(validateActionInput(action, { name: "Sync", schedule_type: "simple", period_seconds: 300 }).valid).toBe(
      true,
    );
    expect(validateActionInput(action, incomplete).valid).toBe(false);
    await expect(run("create_check", incomplete)).resolves.toMatchObject({
      error: { code: "invalid_input", message: "cron_expression is required for a cron schedule" },
    });
    await expect(run("create_check", cron)).resolves.toEqual({ ok: true, output: { uuid } });
    expect(calls().map(({ method, url, body }) => [method, url, body])).toEqual([["POST", `${base}/checks`, cron]]);
  });

  it("says where to look when a create may have gone through", async () => {
    mockApi(Response.json({ error: "Server error" }, { status: 503 }));
    await expect(run("create_http_monitor", { name: "Home", url: "https://example.com" })).resolves.toMatchObject({
      error: { code: "provider_error", message: expect.stringContaining("look in list_http_monitors") },
    });
  });

  it("reads both error shapes and keeps the retry delay", async () => {
    mockApi(
      Response.json({ error: "Invalid API key" }, { status: 401 }),
      Response.json(
        { message: "Invalid. (and 1 more error)", errors: { name: ["Name is missing."], url: ["Url is not valid."] } },
        { status: 422 },
      ),
      Response.json(
        { error: "Rate limit exceeded", retry_after: 45 },
        { status: 429, headers: { "retry-after": "45" } },
      ),
      new Response("Bad gateway", { status: 502 }),
    );
    await expect(run("list_checks")).resolves.toMatchObject({
      error: { code: "authorization_failed", message: "Invalid API key" },
    });
    await expect(run("list_checks")).resolves.toMatchObject({
      error: { code: "invalid_input", message: "Name is missing. Url is not valid." },
    });
    await expect(run("list_checks")).resolves.toMatchObject({
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 45 } } },
    });
    await expect(run("list_checks")).resolves.toMatchObject({
      error: { code: "provider_error", message: "WatchCron request failed with HTTP 502" },
    });
  });
});
