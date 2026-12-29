import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { stalledFetch } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "Refiner request timed out", details: { status: 504 } },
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
  return executors[`refiner.${action}`]!(input, context);
}

function respondWith(body: BodyInit | null, status: number, contentType: string) {
  return vi.fn<typeof fetch>(async () => new Response(body, { status, headers: { "content-type": contentType } }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("refiner requests", () => {
  it("reports 504 when the caller aborts", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(run("get_account_info", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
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

    await expect(run("get_account_info", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when credential validation is aborted", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey(
        { apiKey: "test-key", values: {} },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Refiner request timed out" });
  });

  it.each([
    ["a JSON message", '{"message":"Invalid API key"}', "application/json", 401, "Invalid API key"],
    ["a plain text body", "slow down", "text/plain", 429, "slow down"],
    ["a mislabeled non-JSON body", "slow down", "application/json", 429, "slow down"],
    ["an empty JSON body", "", "application/json", 403, "Refiner request failed with status 403"],
    ["a JSON body without a message", '{"code":7}', "application/json", 403, "Refiner request failed with status 403"],
  ])("keeps the upstream status for %s", async (_name, body, contentType, status, message) => {
    const fetcher = respondWith(body, status, contentType);

    await expect(run("get_account_info", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { message, details: { status } },
    });
  });

  it.each([
    ["an empty body", "", "text/plain", { message: "Refiner request completed.", raw: {} }],
    ["a plain text body", "ok", "text/plain", { message: "ok", raw: { message: "ok" } }],
  ])("still accepts %s from a mutation", async (_name, body, contentType, output) => {
    const fetcher = respondWith(body, 200, contentType);

    await expect(run("track_event", { id: "u1", eventName: "signup" }, fetcher)).resolves.toEqual({
      ok: true,
      output,
    });
  });

  it("still rejects a successful response with invalid JSON", async () => {
    await expect(run("get_account_info", {}, respondWith("<html>", 200, "application/json"))).resolves.toMatchObject({
      ok: false,
      error: { message: "Refiner returned invalid JSON", details: { status: 502 } },
    });
  });
});
