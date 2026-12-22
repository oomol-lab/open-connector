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
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ detalhes: [{ campo: "name", mensagem: "is required" }] }, { status })),
  );
  const result = await executors["olist_tiny.list_orders"]!({}, context);
  expect(result).toMatchObject({ ok: false, error: { code, details: { status } } });
  if (status === 422) expect(result.error?.message).toContain("name: is required");
});
