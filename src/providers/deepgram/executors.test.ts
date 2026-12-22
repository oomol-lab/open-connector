import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "deepgram-test-key",
      values: {},
      profile: { accountId: "deepgram:test", displayName: "Deepgram test", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
}

function abortDuringRequest(controller: AbortController) {
  return vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    controller.abort();
    init?.signal?.throwIfAborted();
    return Response.json({ projects: [] });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("deepgram upstream errors and cancellation", () => {
  it.each([401, 429, 503])("keeps the upstream %i status when the error body is not JSON", async (status) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("upstream error", { status })));

    const result = await executors["deepgram.list_projects"]!({}, createContext());

    expect(result).toMatchObject({ ok: false, error: { message: "upstream error", details: { status } } });
  });

  it("still reports a successful non-JSON body as 502", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("<html></html>")));

    const result = await executors["deepgram.list_projects"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: { message: "Deepgram returned invalid JSON", details: { status: 502 } },
    });
  });

  it("aborts the in-flight action request", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", abortDuringRequest(controller));

    const result = await executors["deepgram.list_projects"]!({}, createContext(controller.signal));

    expect(result).toMatchObject({ ok: false, error: { details: { status: 504 } } });
  });

  it("aborts the in-flight credential validation request", async () => {
    const controller = new AbortController();

    const validation = credentialValidators.apiKey!(
      { apiKey: "deepgram-test-key", values: {} },
      { fetcher: abortDuringRequest(controller), signal: controller.signal },
    );

    await expect(validation).rejects.toMatchObject({ status: 504 });
  });
});
