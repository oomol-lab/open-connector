import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "./executors.ts";
import { hyperliquidActionHandlers } from "./runtime.ts";

const user = "0x0000000000000000000000000000000000000001";

function infoFetcher(answer: (body: Record<string, unknown>) => Response) {
  return vi.fn<typeof fetch>(async (_url, init) => answer(JSON.parse(String(init?.body)) as Record<string, unknown>));
}

describe("Hyperliquid info requests", () => {
  it("reports the null body Hyperliquid returns for an unknown perp dex as invalid input", async () => {
    const fetcher = infoFetcher(() => new Response("null", { headers: { "content-type": "application/json" } }));

    await expect(hyperliquidActionHandlers.get_mids({ dex: "nosuchdex" }, { fetcher })).rejects.toMatchObject({
      status: 400,
      message: "Hyperliquid has no perp dex named nosuchdex.",
    });
    await expect(
      hyperliquidActionHandlers.get_open_orders({ user, dex: "nosuchdex" }, { fetcher }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(hyperliquidActionHandlers.get_mids({}, { fetcher })).rejects.toMatchObject({ status: 502 });

    // Spot balances have no dex, so only the perpetuals request answers null.
    const accountFetcher = infoFetcher((body) =>
      body.type === "clearinghouseState"
        ? new Response("null", { headers: { "content-type": "application/json" } })
        : Response.json({ balances: [] }),
    );
    await expect(
      hyperliquidActionHandlers.get_account({ user, dex: "nosuchdex" }, { fetcher: accountFetcher }),
    ).rejects.toMatchObject({ status: 400 });

    // An empty body is a broken response, not an unknown dex.
    const emptyFetcher = infoFetcher(() => new Response("", { status: 200 }));
    await expect(hyperliquidActionHandlers.get_mids({ dex: "xyz" }, { fetcher: emptyFetcher })).rejects.toMatchObject({
      status: 502,
    });
  });

  it("does not report an unexpected 401 as a credential problem and keeps Retry-After on 429", async () => {
    const unauthorized = infoFetcher(() => new Response("blocked", { status: 401 }));
    await expect(hyperliquidActionHandlers.get_mids({}, { fetcher: unauthorized })).rejects.toMatchObject({
      status: 401,
      code: "provider_error",
    });

    const limited = infoFetcher(() => new Response("rate limited", { status: 429, headers: { "retry-after": "7" } }));
    await expect(hyperliquidActionHandlers.get_mids({}, { fetcher: limited })).rejects.toMatchObject({
      status: 429,
      details: { retryAfterSeconds: 7 },
    });
  });

  it("keeps the plain-text reason of a rejected request body", async () => {
    const fetcher = infoFetcher(
      () => new Response("Failed to deserialize the JSON body into the target type", { status: 422 }),
    );

    await expect(hyperliquidActionHandlers.get_open_orders({ user }, { fetcher })).rejects.toMatchObject({
      status: 422,
      message: "Failed to deserialize the JSON body into the target type",
    });
  });
});

describe("Hyperliquid proxy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses endpoints other than /info, such as the signed /exchange endpoint", async () => {
    await expect(
      proxy({ endpoint: "/exchange", method: "POST", body: {} }, { getCredential: async () => undefined }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "endpoint is not supported for this provider" },
    });
  });

  it("does not follow a redirect from /info to another endpoint", async () => {
    const fetcher = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 307, headers: { location: "https://api.hyperliquid.xyz/exchange" } }),
    );
    vi.stubGlobal("fetch", fetcher);

    await expect(
      proxy({ endpoint: "/info", method: "POST", body: { type: "allMids" } }, { getCredential: async () => undefined }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "provider request failed with HTTP 307" },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("manual");
  });

  it("maps errors like the actions do: 401 and 403 are not credential problems and 429 keeps Retry-After", async () => {
    for (const status of [401, 403]) {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(async () => new Response("blocked", { status })),
      );
      await expect(
        proxy(
          { endpoint: "/info", method: "POST", body: { type: "allMids" } },
          { getCredential: async () => undefined },
        ),
      ).resolves.toMatchObject({ ok: false, error: { code: "provider_error", message: "blocked" } });
    }

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response("rate limited", { status: 429, headers: { "retry-after": "7" } })),
    );
    await expect(
      proxy({ endpoint: "/info", method: "POST", body: { type: "allMids" } }, { getCredential: async () => undefined }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { status: 429, details: { retryAfterSeconds: 7 } } },
    });
  });
});
