import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { stalledFetch } from "../provider-test-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const timedOut = {
  ok: false,
  error: { code: "provider_error", message: "SurveyMethods request timed out", details: { status: 504 } },
};

function run(action: string, input: Record<string, unknown>, signal?: AbortSignal) {
  const context: ExecutionContext = {
    getCredential: async () => ({
      authType: "api_key",
      apiKey: "test-key",
      values: { loginId: "test-login" },
      profile: { accountId: "test-login", displayName: "test-login", grantedScopes: [] },
      metadata: {},
    }),
    signal,
  };
  return executors[`surveymethods.${action}`]!(input, context);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("surveymethods requests", () => {
  it.each([
    ["get_account", {}],
    ["create_email_list", { emailListType: "standard", emailListName: "Customers" }],
  ])("reports 504 when the caller aborts %s", async (action, input) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      stalledFetch(() => controller.abort()),
    );

    await expect(run(action, input, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it.each([200, 400])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        const body = new ReadableStream({
          pull(stream) {
            controller.abort();
            stream.error(controller.signal.reason);
          },
        });
        return new Response(body, { status });
      }),
    );

    await expect(run("get_account", {}, controller.signal)).resolves.toMatchObject(timedOut);
  });

  it("reports 504 when credential validation is aborted", async () => {
    const controller = new AbortController();

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-key", values: { loginId: "test-login" } },
        { fetcher: stalledFetch(() => controller.abort()), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "SurveyMethods request timed out" });
  });

  it("names the parse failure when a successful response is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("<html>maintenance</html>")));

    await expect(run("get_account", {})).resolves.toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: expect.stringMatching(/^SurveyMethods request failed: .*JSON/),
        details: { status: 502 },
      },
    });
  });

  it.each([
    [
      "the status text of a JSON error",
      Response.json({ status: "Invalid API key" }, { status: 401 }),
      401,
      "Invalid API key",
    ],
    [
      "a fallback for other bodies",
      new Response("busy", { status: 429 }),
      429,
      "SurveyMethods request failed with HTTP 429",
    ],
  ])("keeps the upstream status and %s", async (_name, response, status, message) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(response));

    await expect(run("get_account", {})).resolves.toMatchObject({ ok: false, error: { message, details: { status } } });
  });
});
