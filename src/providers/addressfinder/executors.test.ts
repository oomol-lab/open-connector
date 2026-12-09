import { describe, expect, it } from "vitest";
import { addressfinderActionHandlers } from "./executors.ts";

const context = {
  apiKey: "test-key",
  apiSecret: "test-secret",
  fetcher: (async () => Response.json({})) as typeof fetch,
};

describe("Addressfinder verification responses", () => {
  it("returns the flat New Zealand verification payload as the matched address", async () => {
    const fetcher: typeof fetch = async () =>
      Response.json({
        success: true,
        matched: true,
        pxid: "2-2eNwG1oBJExni2nUFJm1cW",
        a: "1 Ghuznee Street, Te Aro, Wellington 6011",
        street: "Ghuznee Street",
        city: "Wellington",
      });

    const result = (await addressfinderActionHandlers.verify_nz_address!(
      { query: "1 Ghuznee Street" },
      {
        ...context,
        fetcher,
      },
    )) as Record<string, unknown>;

    expect(result).toMatchObject({ success: true, matched: true });
    expect(result.address).toMatchObject({
      pxid: "2-2eNwG1oBJExni2nUFJm1cW",
      a: "1 Ghuznee Street, Te Aro, Wellington 6011",
    });
    expect(result.address).not.toHaveProperty("success");
    expect(result.address).not.toHaveProperty("matched");
  });

  it("still reads the nested Australian verification address", async () => {
    const fetcher: typeof fetch = async () =>
      Response.json({
        success: true,
        matched: true,
        address: {
          id: "73e8268c-bd5c-57a0-c20c-bcce334fe361",
          full_address: "274 Harbour Drive, COFFS HARBOUR NSW 2450",
        },
      });

    const result = (await addressfinderActionHandlers.verify_au_address!(
      { query: "274 Harbour Drive" },
      {
        ...context,
        fetcher,
      },
    )) as Record<string, unknown>;

    expect(result).toMatchObject({
      matched: true,
      address: {
        id: "73e8268c-bd5c-57a0-c20c-bcce334fe361",
        full_address: "274 Harbour Drive, COFFS HARBOUR NSW 2450",
      },
    });
  });

  it("returns a null address when the flat New Zealand payload carries address: null", async () => {
    const fetcher: typeof fetch = async () =>
      Response.json({
        success: true,
        matched: false,
        address: null,
      });

    const result = (await addressfinderActionHandlers.verify_nz_address!(
      { query: "1 Ghuznee Street" },
      {
        ...context,
        fetcher,
      },
    )) as Record<string, unknown>;

    expect(result.matched).toBe(false);
    expect(result.address).toBeNull();
  });

  it("returns a null address for the documented unmatched New Zealand payload", async () => {
    const fetcher: typeof fetch = async () =>
      Response.json({
        success: true,
        matched: false,
      });

    const result = (await addressfinderActionHandlers.verify_nz_address!(
      { query: "1 Ghuznee Street" },
      {
        ...context,
        fetcher,
      },
    )) as Record<string, unknown>;

    expect(result.matched).toBe(false);
    expect(result.address).toBeNull();
  });
});
