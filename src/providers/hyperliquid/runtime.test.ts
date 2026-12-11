import { describe, expect, it, vi } from "vitest";
import { proxy } from "./executors.ts";
import { hyperliquidActionHandlers } from "./runtime.ts";

const user = "0x0000000000000000000000000000000000000001";

function infoFetcher(answer: (body: Record<string, unknown>) => Response) {
  return vi.fn<typeof fetch>(async (_url, init) => answer(JSON.parse(String(init?.body)) as Record<string, unknown>));
}

function requestBodies(fetcher: ReturnType<typeof infoFetcher>): unknown[] {
  return fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
}

describe("Hyperliquid info requests", () => {
  it("lists recent fills without a range and switches to fills by time with one", async () => {
    const fetcher = infoFetcher(() => Response.json([]));

    await hyperliquidActionHandlers.get_fills({ user }, { fetcher });
    await hyperliquidActionHandlers.get_fills(
      { user, startTime: 1_700_000_000_000, endTime: 1_700_000_100_000, aggregateByTime: true },
      { fetcher },
    );

    expect(fetcher.mock.calls[0]?.[0]).toBe("https://api.hyperliquid.xyz/info");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    expect(requestBodies(fetcher)).toEqual([
      { type: "userFills", user },
      {
        type: "userFillsByTime",
        user,
        startTime: 1_700_000_000_000,
        endTime: 1_700_000_100_000,
        aggregateByTime: true,
      },
    ]);
  });

  it("rejects a fills range that ends before it starts without calling Hyperliquid", async () => {
    const fetcher = infoFetcher(() => Response.json([]));

    await expect(
      hyperliquidActionHandlers.get_fills({ user, startTime: 2_000, endTime: 1_000 }, { fetcher }),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("combines the perpetuals and spot account requests", async () => {
    const fetcher = infoFetcher((body) =>
      Response.json(body.type === "clearinghouseState" ? { assetPositions: [] } : { balances: [] }),
    );

    await expect(hyperliquidActionHandlers.get_account({ user, dex: "xyz" }, { fetcher })).resolves.toEqual({
      perpetuals: { assetPositions: [] },
      spot: { balances: [] },
    });
    expect(requestBodies(fetcher)).toEqual([
      { type: "clearinghouseState", user, dex: "xyz" },
      { type: "spotClearinghouseState", user },
    ]);
  });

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
  it("refuses endpoints other than /info, such as the signed /exchange endpoint", async () => {
    await expect(
      proxy({ endpoint: "/exchange", method: "POST", body: {} }, { getCredential: async () => undefined }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "endpoint is not supported for this provider" },
    });
  });
});
