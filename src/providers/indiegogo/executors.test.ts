import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const actions: Array<[string, Record<string, unknown>]> = [
  ["get_creator", { urlName: "acme" }],
  ["list_active_crowdfunding_projects", {}],
  ["get_crowdfunding_project", { urlName: "acme-lamp" }],
];

function run(action: string, input: Record<string, unknown>, signal?: AbortSignal) {
  return executors[`indiegogo.${action}`]!(input, { signal } as unknown as ExecutionContext);
}

/** Settle only when the request signal aborts, like a stalled upstream. */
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
  error: { code: "provider_error", message: "Indiegogo request timed out", details: { status: 504 } },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("indiegogo provider executors", () => {
  it.each(actions)("reports 504 when the caller aborts %s", async (action, input) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    await expect(run(action, input, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when Indiegogo does not answer within 30 seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", stalledFetch());

    const result = run("list_active_crowdfunding_projects", {});
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(result).resolves.toMatchObject(timedOut);
  });

  it.each([200, 400])("reports 504 when the caller aborts while a %i body is read", async (status) => {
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

    await expect(run("get_creator", { urlName: "acme" }, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 502 instead of a null creator when a successful response is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>maintenance</html>")));

    await expect(run("get_creator", { urlName: "acme" })).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", details: { status: 502 } },
    });
  });

  it("keeps the upstream status and error payload", async () => {
    const payload = { success: false, message: "The provided URL name is invalid." };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(payload, { status: 400 })));

    await expect(run("get_creator", { urlName: "nope" })).resolves.toEqual({
      ok: false,
      error: {
        code: "invalid_input",
        message: "Indiegogo request failed with status 400",
        details: { status: 400, details: payload },
      },
    });
  });

  it("returns the creator", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ urlName: "acme" })));

    await expect(run("get_creator", { urlName: "acme" })).resolves.toEqual({
      ok: true,
      output: { creator: { urlName: "acme" } },
    });
  });
});
