import { beforeEach, describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { setupProviderFetchTest, stubFetch } from "../provider-test-fetch.ts";
import { bankOfCanadaActions } from "./actions.ts";
import { executors } from "./executors.ts";

const context = { getCredential: async () => undefined };
const usd = { label: "USD/CAD", description: "US dollar to Canadian dollar daily exchange rate" };

beforeEach(setupProviderFetchTest);

describe("Bank of Canada", () => {
  it("splits the rows by series and leaves out days without a value", async () => {
    const calls = stubFetch(() =>
      Response.json({
        groupDetail: { label: "Daily exchange rates" },
        seriesDetail: {
          FXUSDCAD: { ...usd, metadata: { unit: "Canadian dollars per US dollar", frequency: "Business daily" } },
          V39079: { label: "Target for the overnight rate", dimension: { key: "d", name: "Date" } },
        },
        observations: [
          { d: "2026-12-24", FXUSDCAD: { v: "1.4339" }, V39079: { v: "2.75" } },
          { d: "2026-12-23", V39079: { v: "2.75" } },
        ],
      }),
    );
    const series = [
      {
        id: "FXUSDCAD",
        ...usd,
        unit: "Canadian dollars per US dollar",
        frequency: "Business daily",
        observations: [{ key: "2026-12-24", value: 1.4339 }],
      },
      {
        id: "V39079",
        observations: [
          { key: "2026-12-24", value: 2.75 },
          { key: "2026-12-23", value: 2.75 },
        ],
      },
    ];

    await expect(
      executors["bank_of_canada.get_observations"]!({ series: ["FXUSDCAD", "V39079"] }, context),
    ).resolves.toMatchObject({ ok: true, output: { series } });
    await expect(
      executors["bank_of_canada.get_group_observations"]!(
        { group: "FX_RATES_DAILY", startDate: "2026-12-23" },
        context,
      ),
    ).resolves.toMatchObject({
      ok: true,
      output: { group: { id: "FX_RATES_DAILY", label: "Daily exchange rates", description: null }, series },
    });
    expect(calls.map((request) => request.url)).toEqual([
      "https://www.bankofcanada.ca/valet/observations/FXUSDCAD,V39079/json?recent=10&order_dir=desc",
      "https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?start_date=2026-12-23&order_dir=desc",
    ]);
  });

  it("limits series without dates, which the API returns in full", async () => {
    stubFetch(() =>
      Response.json({
        groupDetail: { label: "Nominal bond auctions" },
        seriesDetail: { AUC_BOND_ISIN: { dimension: { key: "bond_id", name: "Dimension of Nominal Bonds" } } },
        observations: [
          { bond_id: "2026-12-17_1", AUC_BOND_ISIN: { v: "CA135087WL43" } },
          { bond_id: "2026-12-10_1", AUC_BOND_ISIN: { v: "CA135087WR13" } },
        ],
      }),
    );

    await expect(
      executors["bank_of_canada.get_group_observations"]!({ group: "AUC_BOND", recent: 1 }, context),
    ).resolves.toMatchObject({
      ok: true,
      output: { series: [{ observations: [{ key: "2026-12-17_1", value: "CA135087WL43" }] }] },
    });
    await expect(
      executors["bank_of_canada.get_group_observations"]!({ group: "AUC_BOND", startDate: "2026-12-01" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("does not accept a number of values together with dates", () => {
    const [action] = bankOfCanadaActions.filter(({ name }) => name === "get_observations");

    expect(validateActionInput(action!, { series: ["V39079"], recent: 5 }).valid).toBe(true);
    expect(validateActionInput(action!, { series: ["V39079"], recent: 5, endDate: "2026-12-24" }).valid).toBe(false);
  });
});
