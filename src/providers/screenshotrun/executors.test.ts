import type { ExecutionContext, ResolvedCredential, TransitFileWriter } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const base = "https://api.screenshotrun.com/v1";
const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "screenshotrun:1", displayName: "Ada", grantedScopes: [] },
  metadata: {},
};
const stored: File[] = [];
const transitFiles = {
  maxBytes: 1024,
  async create(file: File) {
    stored.push(file);
    return {
      fileId: "file-1",
      downloadUrl: "https://files.test/file-1",
      sizeBytes: file.size,
      name: file.name,
      mimeType: file.type,
    };
  },
  async delete() {
    return stored.pop() !== undefined;
  },
} as Partial<TransitFileWriter> as TransitFileWriter;
const context: ExecutionContext = { getCredential: async () => credential, transitFiles };
const run = (name: string, input: Record<string, unknown> = {}, executionContext = context) =>
  executors[`screenshotrun.${name}`]!(input, executionContext);
const apiError = (status: number, code: string, message: string, details?: unknown, headers?: HeadersInit) =>
  Response.json({ error: { code, message, status, details } }, { status, headers });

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
  stored.length = 0;
  vi.unstubAllGlobals();
});

describe("screenshotrun", () => {
  it("validates the key with the account endpoint and reports a refused key as a form error", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe(`${base}/account`);
      return Response.json({ data: { id: 7, name: "Ada", plan: null, subscription: null } });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      profile: { accountId: "screenshotrun:7", displayName: "Ada" },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "wrong", values: {} },
        { fetcher: async () => apiError(401, "INVALID_API_KEY", "Invalid API key.") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key." });
  });

  it("stores the captured file and names it after the returned type", async () => {
    const calls = mockApi(new Response("%PDF", { headers: { "content-type": "application/pdf; charset=binary" } }));
    const input = { url: "https://example.com", format: "pdf", hide_selectors: ["#banner"] };

    await expect(run("capture_screenshot", input)).resolves.toEqual({
      ok: true,
      output: {
        file: {
          fileId: "file-1",
          name: "screenshot.pdf",
          mimeType: "application/pdf",
          sizeBytes: 4,
          downloadUrl: "https://files.test/file-1",
        },
      },
    });
    expect(calls()).toEqual([
      {
        method: "POST",
        url: `${base}/screenshots/capture`,
        authorization: "Bearer test-key",
        body: input,
        redirect: "manual",
      },
    ]);
    expect(await stored[0]!.text()).toBe("%PDF");
  });

  it("does not spend a capture when the file could not be stored", async () => {
    const calls = mockApi();
    await expect(
      run("capture_screenshot", { url: "https://example.com" }, { getCredential: async () => credential }),
    ).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("transit file storage") } });
    expect(calls()).toEqual([]);
  });

  it("refuses a successful response that is not a capture", async () => {
    mockApi(Response.json({ data: { status: "completed" } }));
    await expect(run("capture_screenshot", { url: "https://example.com" })).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: expect.stringContaining("application/json") },
    });
    expect(stored).toEqual([]);
  });

  it("removes an empty capture and reports it", async () => {
    mockApi(new Response(new Uint8Array(), { headers: { "content-type": "image/png" } }));
    await expect(run("capture_screenshot", { url: "https://example.com" })).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "ScreenshotRun returned an empty capture" },
    });
    expect(stored).toEqual([]);
  });

  it("unwraps account data and keeps the Markdown envelope", async () => {
    const page = { meta: { status: 404 }, result: { url: "https://example.com/", markdown: "# Not found" } };
    const calls = mockApi(
      Response.json({ data: { screenshots_used: 1, screenshots_limit: 200, screenshots_remaining: 199 } }),
      Response.json(page),
    );
    await expect(run("get_usage")).resolves.toEqual({
      ok: true,
      output: { screenshots_used: 1, screenshots_limit: 200, screenshots_remaining: 199 },
    });
    await expect(run("get_page_markdown", { url: "https://example.com", scope: "main" })).resolves.toEqual({
      ok: true,
      output: page,
    });
    expect(calls().map(({ method, url, body }) => [method, url, body])).toEqual([
      ["GET", `${base}/account/usage`, undefined],
      ["POST", `${base}/markdown`, { url: "https://example.com", scope: "main" }],
    ]);
  });

  it("maps API errors and names the option that the plan does not include", async () => {
    mockApi(
      apiError(401, "INVALID_API_KEY", "Invalid API key."),
      apiError(402, "USAGE_LIMIT_EXCEEDED", "Monthly limit reached."),
      apiError(422, "VALIDATION_ERROR", "Validation failed.", { dark_mode: ["Not available on your plan."] }),
      apiError(422, "VALIDATION_ERROR", "The width is too small.", { width: ["The width is too small."] }),
      apiError(429, "RATE_LIMIT_EXCEEDED", "Too many requests.", undefined, { "retry-after": "42" }),
      new Response("Bad gateway", { status: 502 }),
    );
    const capture = () => run("capture_screenshot", { url: "https://example.com", dark_mode: true });
    await expect(capture()).resolves.toMatchObject({ error: { code: "authorization_failed" } });
    await expect(capture()).resolves.toMatchObject({ error: { code: "insufficient_credit" } });
    await expect(capture()).resolves.toMatchObject({
      error: { code: "invalid_input", message: "Validation failed. (dark_mode: Not available on your plan.)" },
    });
    await expect(capture()).resolves.toMatchObject({
      error: { code: "invalid_input", message: "The width is too small." },
    });
    await expect(capture()).resolves.toMatchObject({
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 42 } } },
    });
    await expect(capture()).resolves.toMatchObject({
      error: { code: "provider_error", message: "ScreenshotRun request failed with HTTP 502" },
    });
  });

  it("gives a slow page the time it asked for", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    mockApi(new Response("png", { headers: { "content-type": "image/png" } }));
    await run("capture_screenshot", { url: "https://example.com", timeout: 120, delay: 10 });
    expect(timer.mock.calls.map(([, ms]) => ms)).toContain(160_000);
    timer.mockRestore();
  });
});
