import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

function makeContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "zammad-secret-token",
      values: { baseUrl: "https://support.example.com" },
      profile: { accountId: "zammad:support.example.com", displayName: "Zammad", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
}

function run(action: string, input: Record<string, unknown>, signal?: AbortSignal) {
  return executors[`zammad.${action}`]!(input, makeContext(signal));
}

function stalledFetch(onCall?: () => void) {
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    if (!signal) return Response.json({});
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      onCall?.();
    });
  });
}

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "Zammad request timed out", details: { status: 504 } },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("zammad provider executors", () => {
  it("preserves upstream status and text when an error response is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 502 })));

    await expect(run("get_current_user", {})).resolves.toEqual({
      ok: false,
      error: {
        code: "provider_error",
        message: "Zammad request failed with status 502",
        details: { status: 502, details: "<html>Bad Gateway</html>" },
      },
    });
  });

  it("preserves upstream 429 status when an error response is plain text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Too Many Requests", { status: 429 })));

    await expect(run("list_tickets", {})).resolves.toEqual({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Zammad request failed with status 429",
        details: { status: 429, details: "Too Many Requests" },
      },
    });
  });

  it("reports 502 when a successful response is not valid JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>maintenance</html>", { status: 200 })));

    await expect(run("get_current_user", {})).resolves.toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: "Zammad returned invalid JSON",
        details: { status: 502 },
      },
    });
  });

  it("reports 504 when the caller aborts the request", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    await expect(run("get_current_user", {}, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when Zammad does not answer within 30 seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", stalledFetch());

    const result = run("list_tickets", {});
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(result).resolves.toMatchObject(timedOut);
  });

  it.each([200, 500])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = new ReadableStream({
          pull(stream) {
            controller.abort();
            stream.error(controller.signal.reason);
          },
        });
        return new Response(body, { status });
      }),
    );

    await expect(run("get_current_user", {}, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("keeps upstream status and JSON error payload", async () => {
    const payload = { error: "Not authorized" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload, { status: 401 })));

    await expect(run("get_current_user", {})).resolves.toEqual({
      ok: false,
      error: {
        code: "authorization_failed",
        message: "Zammad request failed with status 401",
        details: { status: 401, details: payload },
      },
    });
  });

  it("returns the parsed JSON payload on success", async () => {
    const user = { id: 1, login: "agent@example.com" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(user)));

    await expect(run("get_current_user", {})).resolves.toEqual({
      ok: true,
      output: { user },
    });
  });
});
