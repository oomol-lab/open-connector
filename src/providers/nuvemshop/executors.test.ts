import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";
const credential: Extract<ResolvedCredential, { authType: "oauth2" }> = {
  authType: "oauth2",
  accessToken: "token",
  tokenType: "Bearer",
  profile: { accountId: "42", displayName: "Store", grantedScopes: [] },
  metadata: { user_id: 42 },
};
const context: ExecutionContext = { getCredential: async () => credential };
afterEach(() => vi.unstubAllGlobals());

it.each([
  [400, "invalid_input"],
  [404, "invalid_input"],
  [422, "invalid_input"],
  [401, "provider_error"],
  [403, "provider_error"],
  [429, "rate_limited"],
] as const)("classifies HTTP %i without losing the upstream status", async (status, code) => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ name: ["is required"] }, { status })));
  const result = await executors["nuvemshop.list_products"]!({}, context);
  expect(result).toMatchObject({ ok: false, error: { code, details: { status } } });
  if (status === 422) expect(result.error?.message).toContain("name: is required");
});

it("returns an empty order list for 404 and keeps the error on a single order", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 })),
  );
  expect(await executors["nuvemshop.list_orders"]!({}, context)).toMatchObject({ ok: true, output: { data: [] } });
  expect(await executors["nuvemshop.get_order"]!({ order_id: 2 }, context)).toMatchObject({
    ok: false,
    error: { details: { status: 404 } },
  });
});
