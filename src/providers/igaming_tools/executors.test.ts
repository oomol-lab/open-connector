import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "igaming_tools:api-key", displayName: "iGaming Tools API Key", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const invalidKeyResponse = { detail: "invalid_token", code: "unauthorized" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("iGaming Tools", () => {
  it("validates the API key with a stats request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://i-gaming.tools/api/v1/stats/");
      expect(new Headers(init?.headers).get("authorization")).toBe("Token test-key");
      return Response.json({});
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      metadata: { validationEndpoint: "/stats/" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key as a connection field error with the upstream detail", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => Response.json(invalidKeyResponse, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "invalid_token" });
  });

  it("asks the caller to reconnect when a stored key is rejected during execution", async () => {
    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));

    await expect(executors["igaming_tools.list_regulators"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "invalid_token" },
    });
  });

  it("searches slots with filters and returns the next cursor", async () => {
    const slot = { slug: "gates-of-olympus-b7", name: "Gates of Olympus", rtp_default: "96.50" };
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      const requested = new URL(url.toString());
      expect(requested.pathname).toBe("/api/v1/slots/");
      expect(requested.searchParams.get("search")).toBe("olympus");
      expect(requested.searchParams.get("has_bonus_buy")).toBe("true");
      expect(requested.searchParams.get("rtp_min")).toBe("96");
      return Response.json({
        next: "https://i-gaming.tools/api/v1/slots/?cursor=abc123&search=olympus",
        previous: null,
        results: [slot],
      });
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["igaming_tools.search_slots"]!({ search: "olympus", has_bonus_buy: true, rtp_min: 96 }, context),
    ).resolves.toEqual({ ok: true, output: { slots: [slot], nextCursor: "abc123" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("returns the slot record without the screenshot envelope", async () => {
    const data = { slug: "sweet-bonanza", name: "Sweet Bonanza", rtp_variants: [{ rtp: "96.51", is_default: true }] };
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
      expect(url.toString()).toBe("https://i-gaming.tools/api/v1/slots/sweet-bonanza/");
      return Response.json({ data, spec_sheet: {}, assets: { screenshots: [] } });
    });

    await expect(executors["igaming_tools.get_slot"]!({ slug: "sweet-bonanza" }, context)).resolves.toEqual({
      ok: true,
      output: { slot: data },
    });
  });

  it("rejects dot path segments before any request", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["igaming_tools.get_provider"]!({ slug: ".." }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
