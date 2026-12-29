import type { ExecutionContext } from "../../core/types.ts";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

function contextFor(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "secret",
      values: {},
      profile: { accountId: "a", displayName: "a", grantedScopes: [] },
      metadata: {},
    }),
  };
}

const run = (fetcher: typeof fetch, signal?: AbortSignal) => {
  vi.stubGlobal("fetch", fetcher);
  return executors["pagerduty.get_current_user"]!({}, contextFor(signal));
};

beforeEach(setupProviderFetchTest);

describe("pagerduty provider executors", () => {
  it("keeps the upstream status for non-JSON error bodies", async () => {
    const result = await run((async () => new Response("Too many requests", { status: 429 })) as typeof fetch);

    expect(result).toMatchObject({ ok: false, error: { code: "rate_limited", message: "Too many requests" } });
  });

  it("forwards the execution signal and reports an abort as a timeout", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await run(
      (async (_url, init) => {
        init?.signal?.throwIfAborted();
        return Response.json({ user: { id: "u1" } });
      }) as typeof fetch,
      controller.signal,
    );

    expect(result).toMatchObject({ ok: false, error: { message: "pagerduty request timed out" } });
  });

  it("forwards the signal during credential validation", async () => {
    const controller = new AbortController();
    controller.abort();
    const validation = credentialValidators.apiKey!(
      { apiKey: "secret", values: {} },
      {
        signal: controller.signal,
        fetcher: (async (_url, init) => {
          init?.signal?.throwIfAborted();
          return Response.json({ user: { id: "u1" } });
        }) as typeof fetch,
      },
    );

    await expect(validation).rejects.toMatchObject({ status: 504 });
  });
});
