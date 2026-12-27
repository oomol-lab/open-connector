import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "SimpleLocalize request timed out", details: { status: 504 } },
};

function run(action: string, input: Record<string, unknown>, fetcher: typeof fetch, signal?: AbortSignal) {
  vi.stubGlobal("fetch", fetcher);
  const context: ExecutionContext = {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "test-key",
      values: {},
      profile: { accountId: "proj-1", displayName: "Project", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
  return executors[`simplelocalize.${action}`]!(input, context);
}

function respondWith(body: BodyInit | null, status: number, contentType: string) {
  return vi.fn<typeof fetch>(async () => new Response(body, { status, headers: { "content-type": contentType } }));
}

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

describe("simplelocalize requests", () => {
  it("reports 504 when the caller aborts", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(run("get_project", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when SimpleLocalize does not answer within 30 seconds", async () => {
    vi.useFakeTimers();

    const result = run("get_project", {}, stalledFetch());
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(result).resolves.toMatchObject(timedOut);
  });

  it.each([200, 500])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });
    const fetcher = respondWith(body, status, "application/json");

    await expect(run("get_project", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when credential validation is aborted", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "SimpleLocalize request timed out" });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hang up"));

    await expect(run("get_project", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { message: "SimpleLocalize request failed: socket hang up", details: { status: 502 } },
    });
  });

  it.each([
    ["a JSON body", '{"message":"Invalid token"}', "application/json", 401],
    ["a plain text body", "Too Many Requests", "text/plain", 429],
    ["an HTML error body", "<html>Bad Gateway</html>", "text/html", 502],
    ["an empty body", "", "application/json", 403],
  ])("preserves the upstream status for %s", async (_name, body, contentType, status) => {
    const fetcher = respondWith(body, status, contentType);

    await expect(run("get_project", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: {
        message: `SimpleLocalize request failed with status ${status}`,
        details: { status },
      },
    });
  });

  it("reports 502 for a successful response with invalid JSON", async () => {
    const fetcher = respondWith("<html>not json</html>", 200, "application/json");

    await expect(run("get_project", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { message: "SimpleLocalize returned invalid JSON", details: { status: 502 } },
    });
  });

  it("still returns parsed data for a valid response", async () => {
    const fetcher = respondWith('{"data":{"projectToken":"tok_1","name":"Demo"}}', 200, "application/json");

    await expect(run("get_project", {}, fetcher)).resolves.toEqual({
      ok: true,
      output: { data: { projectToken: "tok_1", name: "Demo" } },
    });
  });

  it("still accepts an empty body on a successful mutation", async () => {
    const fetcher = respondWith(null, 204, "application/json");

    await expect(run("delete_language", { languageKey: "en" }, fetcher)).resolves.toEqual({
      ok: true,
      output: { success: true },
    });
  });
});
