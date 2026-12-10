import type { Schema } from "@cfworker/json-schema";

import { Validator } from "@cfworker/json-schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { defillamaActions } from "./actions.ts";
import { executors } from "./executors.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DeFiLlama response contracts", () => {
  // Minimal versions of what the free API returns: DeFiLlama's OpenAPI marks these fields
  // nullable and sends stablecoin chart dates as strings.
  const overview = {
    protocols: [
      { name: "Active protocol", total24h: 1250000 },
      { name: "Inactive protocol", total24h: null },
    ],
  };

  it.each([
    ["get_overview_dexs", {}, overview],
    ["get_overview_dexs_by_chain", { chain: "Ethereum" }, overview],
    ["get_overview_fees", {}, overview],
    ["get_overview_fees_by_chain", { chain: "Ethereum" }, overview],
    ["get_overview_options", {}, overview],
    [
      "get_overview_options_by_chain",
      { chain: "Ethereum" },
      { protocols: [{ name: "Quiet options venue", total24h: null, total48hto24h: null }] },
    ],
    ["get_overview_open_interest", {}, overview],
    ["get_protocols", {}, [{ name: "New protocol", tvl: null, change_1d: null, change_7d: null }]],
    ["get_stablecoins_stablecoins", {}, { peggedAssets: [{ name: "Unpriced stablecoin", price: null }] }],
    ["get_stablecoins_stablecoincharts_all", {}, [{ date: "1609459200" }]],
    ["get_stablecoins_stablecoincharts_by_chain", { chain: "Ethereum" }, [{ date: "1609459200" }]],
  ])("accepts the documented %s response", async (name, input, body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json(body)),
    );
    const action = defillamaActions.find((action) => action.name === name)!;
    const result = await executeAction(action, executors[`defillama.${name}`], input, {
      getCredential: async () => undefined,
    });

    expect(result.ok).toBe(true);
    expect(new Validator(action.outputSchema as Schema, "2020-12", false).validate(result.output).errors).toEqual([]);
  });
});
