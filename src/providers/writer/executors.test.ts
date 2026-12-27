import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "Writer request timed out", details: { status: 504 } },
};

function run(action: string, input: Record<string, unknown>, signal?: AbortSignal) {
  const context: ExecutionContext = {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "test-key",
      values: {},
      profile: { accountId: "writer-api-key", displayName: "Writer API Key", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
  return executors[`writer.${action}`]!(input, context);
}

/** Settle only when the request signal aborts, like a stalled upstream. */
function stalledFetch(onCall?: () => void) {
  return vi.fn<typeof fetch>(async (_url, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error("request sent without a signal");
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      onCall?.();
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("writer requests", () => {
  it.each([
    ["list_models", {}],
    ["create_chat_completion", { model: "palmyra-x-004", messages: [{ role: "user", content: "hi" }] }],
  ])("reports 504 when the caller aborts %s", async (action, input) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    await expect(run(action, input, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when Writer does not answer within 30 seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", stalledFetch());

    const result = run("list_models", {});
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(result).resolves.toMatchObject(timedOut);
  });

  it.each([200, 400])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        const body = new ReadableStream({
          pull(stream) {
            controller.abort();
            stream.error(controller.signal.reason);
          },
        });
        return new Response(body, { status });
      }),
    );

    await expect(run("list_models", {}, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when credential validation is aborted", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Writer request timed out" });
  });

  it("reports 502 when a successful response is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("<html>maintenance</html>")));

    await expect(run("list_models", {})).resolves.toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: expect.stringMatching(/^Writer request failed:/),
        details: { status: 502 },
      },
    });
  });

  it("preserves Retry-After on 429 responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          Response.json(
            { tpe: "rate_limit", message: "Too many requests" },
            { status: 429, headers: { "retry-after": "45" } },
          ),
        ),
    );

    await expect(run("list_models", {})).resolves.toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Too many requests",
        details: {
          status: 429,
          details: { type: "rate_limit", message: "Too many requests", retryAfterSeconds: 45 },
        },
      },
    });
  });

  it("keeps network failures as 502", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hang up")));

    await expect(run("list_models", {})).resolves.toMatchObject({
      ok: false,
      error: { message: "Writer request failed: socket hang up", details: { status: 502 } },
    });
  });

  it.each([
    [
      "descriptions from JSON errors array",
      Response.json({ tpe: "bad_request", errors: [{ description: "Model not found" }] }, { status: 422 }),
      400,
      "Model not found",
    ],
    [
      "fallback for non-JSON error bodies",
      new Response("bad gateway", { status: 502 }),
      502,
      "Writer API request failed with HTTP 502",
    ],
  ])("keeps the upstream error mapping for %s", async (_name, response, status, message) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(response));

    await expect(run("list_models", {})).resolves.toMatchObject({ ok: false, error: { message, details: { status } } });
  });
});
