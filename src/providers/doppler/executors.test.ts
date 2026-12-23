import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

// The reason @hono/node-server aborts a request with when the client disconnects.
const disconnectReason = "Client connection prematurely closed.";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "Doppler request timed out", details: { status: 504 } },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "doppler-test-token",
      values: {},
      profile: { accountId: "doppler:test", displayName: "Doppler test", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
}

/** A fetch that only settles when the request signal aborts, like a stalled upstream. */
function stalledFetch(onCall?: () => void) {
  return vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        onCall?.();
      }),
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("doppler request cancellation and transport errors", () => {
  it.each([
    ["list_projects", {}],
    ["list_config_logs", { project: "app", config: "dev" }],
    ["list_service_tokens", { project: "app", config: "dev" }],
    ["download_secrets", {}],
    ["list_integrations", {}],
    ["list_change_requests", {}],
  ])("reports a cancelled %s as a timeout", async (action, input) => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());
    vi.stubGlobal("fetch", fetcher);

    await expect(executors[`doppler.${action}`]!(input, createContext(controller.signal))).resolves.toMatchObject(
      timedOut,
    );
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("recognizes a caller abort whose reason is not an AbortError", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort(disconnectReason)),
    );

    await expect(executors["doppler.list_projects"]!({}, createContext(controller.signal))).resolves.toMatchObject(
      timedOut,
    );
  });

  it("reports an abort while the body is being read as a timeout", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_url, init) => {
        const body = new ReadableStream({
          start(stream) {
            init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), { once: true });
          },
          pull() {
            controller.abort();
          },
        });
        return new Response(body, { headers: { "content-type": "application/json" } });
      }),
    );

    await expect(executors["doppler.list_projects"]!({}, createContext(controller.signal))).resolves.toMatchObject(
      timedOut,
    );
  });

  it("times out a stalled credential validation", async () => {
    vi.useFakeTimers();
    const result = expect(
      credentialValidators.apiKey!({ apiKey: "doppler-test-token", values: {} }, { fetcher: stalledFetch() }),
    ).rejects.toMatchObject({ status: 504, message: "Doppler request timed out" });

    await vi.advanceTimersByTimeAsync(30_000);
    await result;
  }, 2_000);

  it.each([
    [
      "waits for the initial sync when awaitInitialSync is set",
      true,
      { ok: true, output: { sync: { slug: "sync-1" } } },
    ],
    ["keeps the default timeout without awaitInitialSync", undefined, timedOut],
  ])(
    "create_sync %s",
    async (_name, awaitInitialSync, expected) => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          (_url, init) =>
            new Promise<Response>((resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
              setTimeout(() => resolve(Response.json({ sync: { slug: "sync-1" } })), 38_000);
            }),
        ),
      );

      const result = executors["doppler.create_sync"]!(
        { project: "app", config: "dev", integration: "integration-1", data: {}, awaitInitialSync },
        createContext(),
      );
      await vi.advanceTimersByTimeAsync(38_000);
      await expect(result).resolves.toMatchObject(expected);
    },
    2_000,
  );

  it("keeps network failures as 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hang up"));

    await expect(
      credentialValidators.apiKey!({ apiKey: "doppler-test-token", values: {} }, { fetcher }),
    ).rejects.toMatchObject({ status: 502, message: "Doppler request failed: socket hang up" });
  });

  it("keeps the upstream status and message of HTTP errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ messages: ["Rate limited"] }, { status: 429 })),
    );

    await expect(executors["doppler.list_projects"]!({}, createContext())).resolves.toMatchObject({
      ok: false,
      error: { message: "Rate limited", details: { status: 429 } },
    });
  });
});
