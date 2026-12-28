import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "Parma request timed out", details: { status: 504 } },
};

function run(action: string, input: Record<string, unknown>, fetcher: typeof fetch, signal?: AbortSignal) {
  vi.stubGlobal("fetch", fetcher);
  const context: ExecutionContext = {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "test-key",
      values: {},
      profile: { accountId: "acme", displayName: "acme", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
  return executors[`parma.${action}`]!(input, context);
}

function respondWith(body: BodyInit | null, status: number, contentType = "application/json") {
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

describe("parma requests", () => {
  it("reports 504 when the caller aborts", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(run("list_deals", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when Parma does not answer within 30 seconds", async () => {
    vi.useFakeTimers();

    const result = run("list_deals", {}, stalledFetch());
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

    await expect(run("list_deals", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when credential validation is aborted", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: {} },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Parma request timed out" });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hang up"));

    await expect(run("list_deals", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { message: "Parma request failed: socket hang up", details: { status: 502 } },
    });
  });

  it.each([
    ["a JSON body", '{"error":"Unauthorized"}', "application/json", 401],
    ["a plain text body", "Too Many Requests", "text/plain", 429],
    ["an HTML error page", "<html>503 Service Unavailable</html>", "text/html", 503],
    ["an empty body", "", "application/json", 403],
  ])("preserves upstream status for %s", async (_name, body, contentType, status) => {
    const fetcher = respondWith(body, status, contentType);

    await expect(run("list_deals", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { message: `Parma request failed with status ${status}`, details: { status } },
    });
  });

  it("rejects a 200 response with invalid JSON as 502", async () => {
    const fetcher = respondWith("<html>unexpected</html>", 200, "text/html");

    await expect(run("list_deals", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { message: "Parma returned invalid JSON", details: { status: 502 } },
    });
  });

  it("returns { deleted: true } for delete routes with an empty body", async () => {
    const fetcher = respondWith("", 200, "application/json");

    await expect(run("delete_relationship", { id: "rel-1" }, fetcher)).resolves.toEqual({
      ok: true,
      output: { deleted: true },
    });
  });

  it("returns parsed JSON payload for successful GET", async () => {
    const fetcher = respondWith('{"data":[{"id":"d1"}]}', 200, "application/json");

    await expect(run("list_deals", {}, fetcher)).resolves.toEqual({
      ok: true,
      output: { data: [{ id: "d1" }] },
    });
  });

  it.each(["", "null", "{}", '{"data":{}}', '{"data":{"user":{"id":" "}}}'])(
    "rejects a missing identity in a 200 response (%j)",
    async (body) => {
      const fetcher = respondWith(body, 200);
      await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject(
        { status: 502 },
      );
    },
  );

  it.each([
    { data: { account: { id: 42, name: "Team" }, user: { id: "u1" } }, accountId: "42", displayName: "Team" },
    { data: { user: { id: "u1", email: "me@example.com" } }, accountId: "u1", displayName: "me@example.com" },
  ])("validates the identity for $accountId", async ({ data, accountId, displayName }) => {
    const fetcher = respondWith(JSON.stringify({ data }), 200);
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      profile: { accountId, displayName },
    });
  });
});
