import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

function contextWith(values: Record<string, string>): ExecutionContext {
  return {
    getCredential: async () => ({
      authType: "custom_credential",
      values,
      profile: { accountId: "darkeye", displayName: "DarkEye", grantedScopes: [] },
      metadata: {},
    }),
  };
}
afterEach(() => vi.unstubAllGlobals());

it("resolves the product key from the runtime credential and keeps a missing product key local", async () => {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer hibr-key");
    return Response.json({ results: [], pagination: { has_next: false } });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(
    executors["darkeye.hibr_search_metadata"]!(
      { fields: ["email"], term: "a@example.com" },
      contextWith({ hibrApiKey: "hibr-key" }),
    ),
  ).resolves.toMatchObject({ ok: true, output: { records: [] } });
  await expect(
    executors["darkeye.breach_house_search"]!({ query: "acme" }, contextWith({ hibrApiKey: "hibr-key" })),
  ).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining("Breach House API key") } });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("rejects an empty credential and validates a Breach House key through the injected transport", async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe("https://breach.house/api/v1/me");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer key");
    return Response.json({ email: "private@example.com" });
  });
  await expect(credentialValidators.customCredential!({ values: {} }, { fetcher })).rejects.toMatchObject({
    status: 400,
  });
  await expect(
    credentialValidators.customCredential!({ values: { hibrApiKey: "key" } }, { fetcher }),
  ).resolves.toMatchObject({ profile: { displayName: "DarkEye (HaveIBeenRansom)" } });
  expect(fetcher).not.toHaveBeenCalled();
  await expect(
    credentialValidators.customCredential!({ values: { breachHouseApiKey: "key" } }, { fetcher }),
  ).resolves.toMatchObject({
    profile: { displayName: "DarkEye (Breach House)" },
    metadata: { products: ["Breach House"] },
  });
  expect(fetcher).toHaveBeenCalledOnce();
});
