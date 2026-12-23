import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "phx_test_123",
  values: { apiKey: "phx_test_123", baseUrl: "https://us.posthog.com" },
  metadata: {},
  profile: { accountId: "acct_123", displayName: "PostHog API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => apiKeyCredential,
  } as unknown as ExecutionContext;
}

/** A fetch that only settles when the request signal aborts, like a stalled upstream. */
function stalledFetch(onCall: () => void) {
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    if (!signal) return Response.json({});
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      onCall();
    });
  });
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("posthog provider executors", () => {
  it.each([
    ["get_current_user", {}],
    ["list_projects", {}],
    ["list_projects", { organization_id: "org_1" }],
    ["list_event_definitions", { project_id: "1" }],
  ])("reports 504 when the caller aborts %s %j", async (action, input) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    const result = await executors[`posthog.${action}`]!(input, createContext(controller.signal));

    expect(result).toMatchObject({ ok: false, error: { message: "PostHog request timed out" } });
  });

  it("does not report success when the caller aborts while the body is read", async () => {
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
        return new Response(body, { headers: { "content-type": "application/json" } });
      }),
    );

    const result = await executors["posthog.get_current_user"]!({}, createContext(controller.signal));

    expect(result).toMatchObject({ ok: false, error: { message: "PostHog request timed out" } });
  });

  it("forwards the caller signal during apiKey credential validation", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "phx_test_123", values: { baseUrl: "https://us.posthog.com" } },
        { fetcher: fetcher as typeof fetch, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("lets a blocking query outlast the default provider timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
            setTimeout(() => resolve(Response.json({ results: [[1]] })), 38_000);
          }),
      ),
    );

    const pending = executors["posthog.run_query"]!(
      { project_id: "1", query: { kind: "HogQLQuery", query: "select 1" } },
      createContext(),
    );
    await vi.advanceTimersByTimeAsync(38_000);

    expect(await pending).toMatchObject({ ok: true, output: { results: [[1]] } });
  });

  it("reports an interrupted success body as a provider failure", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new TypeError("terminated"));
            },
          }),
        ),
    );

    const result = await executors["posthog.get_current_user"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error", details: { status: 502 } } });
  });

  it("rejects malformed JSON without exposing the response body", async () => {
    vi.stubGlobal("fetch", async () => new Response("invalid JSON"));
    const result = await executors["posthog.get_current_user"]!({}, createContext());
    expect(result).toMatchObject({
      ok: false,
      error: { message: "PostHog returned malformed JSON", details: { status: 502 } },
    });
  });

  it("keeps the upstream status of an HTTP error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ detail: "slow down" }, { status: 429 })),
    );

    const result = await executors["posthog.get_current_user"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "slow down", details: { status: 429 } },
    });
  });
});
