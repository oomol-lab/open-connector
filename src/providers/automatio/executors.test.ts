import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const base = "https://automatio.ai/api/v1";
const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "automatio:key-1", displayName: "My key", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const run = (name: string, input: Record<string, unknown> = {}) => executors[`automatio.${name}`]!(input, context);
const apiError = (status: number, error: string, action?: string, headers?: HeadersInit) =>
  Response.json({ error, remedy: action ? { action } : undefined }, { status, headers });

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

describe("automatio", () => {
  it("validates the key with /me and reports a refused key as a form error", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe(`${base}/me`);
      return Response.json({ key: { id: "key-1", name: "My key" }, capabilities: {}, limits: {} });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      profile: { accountId: "automatio:key-1", displayName: "My key" },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "wrong", values: {} },
        { fetcher: async () => apiError(401, "Invalid API key.") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key." });
  });

  it("sends every action to its endpoint without following redirects", async () => {
    const calls = mockApi(...Array.from({ length: 7 }, () => Response.json({ ok: 1 })));
    const task = { goal: "Summarize example.com", idempotencyKey: "task-1" };

    await run("search_web", { query: "example domains", country: "us" });
    await run("read_page", { url: "https://example.com" });
    await run("take_screenshot", { url: "https://example.com", device: "mobile" });
    await run("start_task", task);
    await run("get_task", { jobId: "a/b" });
    await run("cancel_task", { jobId: "job-1" });
    await run("get_key_info");

    expect(calls().map(({ method, url, body }) => [method, url, body])).toEqual([
      ["POST", `${base}/tools/web_search`, { query: "example domains", country: "us" }],
      ["POST", `${base}/tools/web_read_url`, { url: "https://example.com" }],
      ["POST", `${base}/tools/web_screenshot`, { url: "https://example.com", device: "mobile" }],
      ["POST", `${base}/agent`, task],
      ["GET", `${base}/agent/a%2Fb`, undefined],
      ["POST", `${base}/agent/job-1/cancel`, undefined],
      ["GET", `${base}/me`, undefined],
    ]);
    expect(calls().every((call) => call.authorization === "Bearer test-key" && call.redirect === "manual")).toBe(true);
  });

  it("refuses a job ID that would leave the task endpoint", async () => {
    const calls = mockApi();
    await expect(run("cancel_task", { jobId: ".." })).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(calls()).toEqual([]);
  });

  it("maps API errors and adds what the key owner can do", async () => {
    mockApi(
      apiError(403, "This key cannot run tasks.", "Create a key with Agent runs on."),
      apiError(402, "The account has no credits left."),
      apiError(400, "Not a web address.", "Not a web address."),
      apiError(429, "Too many requests.", undefined, { "retry-after": "42" }),
      new Response("Bad gateway", { status: 502 }),
    );
    const read = () => run("read_page", { url: "https://example.com" });
    await expect(read()).resolves.toMatchObject({
      error: {
        code: "authorization_failed",
        message: "This key cannot run tasks. Create a key with Agent runs on.",
      },
    });
    await expect(read()).resolves.toMatchObject({ error: { code: "insufficient_credit" } });
    await expect(read()).resolves.toMatchObject({ error: { code: "invalid_input", message: "Not a web address." } });
    await expect(read()).resolves.toMatchObject({
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 42 } } },
    });
    await expect(read()).resolves.toMatchObject({ error: { code: "provider_error" } });
  });
});
