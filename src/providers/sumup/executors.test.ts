import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderRequestError } from "../provider-runtime.ts";
import { credentialValidators, executors } from "./executors.ts";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "SumUp request timed out", details: { status: 504 } },
};

function run(action: string, input: Record<string, unknown>, fetcher: typeof fetch, signal?: AbortSignal) {
  vi.stubGlobal("fetch", fetcher);
  const context: ExecutionContext = {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "test-key",
      values: {},
      profile: { accountId: "api_key", displayName: "SumUp API Key", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
  return executors[`sumup.${action}`]!(input, context);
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

describe("sumup requests", () => {
  it("reports 504 when the caller aborts", async () => {
    const controller = new AbortController();
    const fetcher = stalledFetch(() => controller.abort());

    await expect(run("list_checkouts", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when SumUp does not answer within 30 seconds", async () => {
    vi.useFakeTimers();

    const result = run("list_checkouts", {}, stalledFetch());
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

    await expect(run("list_checkouts", {}, fetcher, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hang up"));

    await expect(run("list_checkouts", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "SumUp request failed: socket hang up", details: { status: 502 } },
    });
  });

  it.each([
    [
      "a JSON error body",
      '{"error_code":"UNAUTHORIZED","message":"Invalid API key"}',
      "application/json",
      401,
      "authorization_failed",
      { error_code: "UNAUTHORIZED", message: "Invalid API key" },
    ],
    ["a plain text 429 body", "Too Many Requests", "text/plain", 429, "rate_limited", "Too Many Requests"],
    [
      "an HTML 502 error body",
      "<html>Bad Gateway</html>",
      "text/html",
      502,
      "provider_error",
      "<html>Bad Gateway</html>",
    ],
    [
      "an HTML 503 error body",
      "<html>Service Unavailable</html>",
      "text/html",
      503,
      "provider_error",
      "<html>Service Unavailable</html>",
    ],
  ])(
    "preserves upstream status and payload for %s",
    async (_name, body, contentType, status, code, expectedPayload) => {
      const fetcher = respondWith(body, status, contentType);

      await expect(run("list_checkouts", {}, fetcher)).resolves.toEqual({
        ok: false,
        error: {
          code,
          message: `SumUp request failed with status ${status}`,
          details: { status, details: expectedPayload },
        },
      });
    },
  );

  it("preserves upstream status for an empty error body", async () => {
    const fetcher = respondWith("", 403, "application/json");

    await expect(run("list_checkouts", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: {
        code: "authorization_failed",
        message: "SumUp request failed with status 403",
        details: { status: 403 },
      },
    });
  });

  it("reports 502 for a successful response with invalid JSON", async () => {
    const fetcher = respondWith("<html>maintenance</html>", 200, "application/json");

    await expect(run("list_checkouts", {}, fetcher)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "SumUp returned invalid JSON", details: { status: 502 } },
    });
  });

  it("returns parsed data for a valid response", async () => {
    const fetcher = respondWith('{"customer_id":"cust_1"}', 200, "application/json");

    await expect(run("get_customer", { customer_id: "cust_1" }, fetcher)).resolves.toEqual({
      ok: true,
      output: { customer: { customer_id: "cust_1" } },
    });
  });

  it("accepts an empty body on a successful response", async () => {
    const fetcher = respondWith(null, 204, "application/json");

    await expect(run("deactivate_checkout", { checkout_id: "chk_1" }, fetcher)).resolves.toEqual({
      ok: true,
      output: { checkout: null },
    });
  });
});

describe("sumup credential validation", () => {
  it("reports 504 when credential validation is aborted", async () => {
    const controller = new AbortController();

    const error = await credentialValidators.apiKey!(
      { apiKey: "test-key", values: {} },
      { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error).toMatchObject({ status: 504, message: "SumUp request timed out" });
  });

  it("reports 504 when credential validation does not answer within 30 seconds", async () => {
    vi.useFakeTimers();

    const result = credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher: stalledFetch() });
    const caught = result.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);

    const error = await caught;
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error).toMatchObject({ status: 504, message: "SumUp request timed out" });
  });

  it("reports 504 when the caller aborts while reading a credential validation error body", async () => {
    const controller = new AbortController();
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });

    const error = await credentialValidators.apiKey!(
      { apiKey: "test-key", values: {} },
      { fetcher: respondWith(body, 500, "text/plain"), signal: controller.signal },
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error).toMatchObject({ status: 504, message: "SumUp request timed out" });
  });

  it("maps credential validation network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket hang up"));

    const error = await credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error).toMatchObject({ status: 502, message: "SumUp request failed: socket hang up" });
  });

  it.each([200, 403])("accepts HTTP %i during credential validation", async (status) => {
    const fetcher = respondWith("[]", status, "application/json");

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      profile: { accountId: "api_key", displayName: "SumUp API Key" },
      metadata: { apiBaseUrl: "https://api.sumup.com", validationEndpoint: "/v0.1/checkouts" },
    });
  });

  it("preserves upstream status and error text when credential validation fails", async () => {
    const fetcher = respondWith("Unauthorized", 401, "text/plain");

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 401,
      message: "Unauthorized",
    });
  });

  it("falls back to a status message when credential validation returns an empty error body", async () => {
    const fetcher = respondWith("", 502, "text/html");

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "SumUp credential validation failed with 502",
    });
  });
});
