import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { credentialValidators, executors, proxy } from "./executors.ts";

const context: ExecutionContext = {
  getCredential: async () => ({
    authType: "api_key",
    apiKey: "test-key",
    values: {},
    profile: { accountId: "user", displayName: "User", grantedScopes: [] },
    metadata: {},
  }),
};
afterEach(() => vi.unstubAllGlobals());

it.each(["", "   ", "\t\n"])("rejects a supplied blank retry key %j before submitting", async (idempotency_key) => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(
    await executors["geoeval.create_query"]!({ query: "question", targets: ["a"], idempotency_key }, context),
  ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(fetcher).not.toHaveBeenCalled();
});
it("preserves a trimmed retry key across submissions and permits an omitted key", async () => {
  const keys: Array<string | null> = [];
  vi.stubGlobal("fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get("Idempotency-Key"));
    return Response.json({ query_id: "q", status: "pending" });
  });
  for (const idempotency_key of [" retry-key ", " retry-key ", undefined]) {
    expect(
      await executors["geoeval.create_query"]!({ query: "question", targets: ["a"], idempotency_key }, context),
    ).toMatchObject({ ok: true });
  }
  expect(keys).toEqual(["retry-key", "retry-key", null]);
});
it.each([" ", "not-a-url", "http://example.com/callback"])(
  "rejects malformed callback %j without submitting",
  async (callback_url) => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(
      await executors["geoeval.create_query"]!({ query: "question", targets: ["a"], callback_url }, context),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);
it.each([
  [401, {}, "provider_error"],
  [401, { code: "unauthorized", message: "invalid key" }, "authorization_failed"],
  [403, { code: "forbidden", message: "account blocked" }, "provider_error"],
  [429, { code: "rate_limited" }, "rate_limited"],
])("classifies HTTP %i consistently for actions and proxy", async (status, body, code) => {
  vi.stubGlobal("fetch", async () => Response.json(body, { status }));
  const expected = { ok: false, error: { code, details: { status } } };
  expect(await executors["geoeval.get_me"]!({}, context)).toMatchObject(expected);
  expect(await proxy({ method: "GET", endpoint: "/v1/me" }, context)).toMatchObject(expected);
});
it("keeps non-JSON authentication responses ambiguous and validation errors actionable", async () => {
  vi.stubGlobal("fetch", async () => new Response("gateway denied", { status: 401 }));
  expect(await proxy({ method: "GET", endpoint: "/v1/me" }, context)).toMatchObject({
    ok: false,
    error: { code: "provider_error", details: { status: 401 } },
  });
  await expect(
    credentialValidators.apiKey!(
      { apiKey: "test-key", values: {} },
      {
        fetcher: async () => Response.json({ code: "unauthorized" }, { status: 401 }),
      },
    ),
  ).rejects.toMatchObject({ status: 400, code: "invalid_input" });
});
