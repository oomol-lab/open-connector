import { beforeEach, describe, expect, it } from "vitest";
import { setupProviderFetchTest, stubFetch } from "../provider-test-fetch.ts";
import { executors } from "./executors.ts";

const context = { getCredential: async () => undefined };

beforeEach(setupProviderFetchTest);

describe("World Bank", () => {
  it("returns the values of some or all countries", async () => {
    const calls = stubFetch(() =>
      Response.json([
        { page: 1, pages: 1, per_page: 1000, total: 2, lastupdated: "2026-12-16" },
        [
          { country: { id: "CA", value: "Canada" }, countryiso3code: "CAN", date: "2025", value: 41651653 },
          { country: { id: "XD", value: "High income" }, countryiso3code: "", date: "2025", value: null },
        ],
      ]),
    );

    await expect(executors["world_bank.get_indicator_values"]!({ indicator: "SP.POP.TOTL" }, context)).resolves.toEqual(
      {
        ok: true,
        output: {
          values: [
            { countryCode: "CAN", countryName: "Canada", date: "2025", value: 41651653 },
            { countryCode: "HIC", countryName: "High income", date: "2025", value: null },
          ],
          page: 1,
          pageCount: 1,
          totalCount: 2,
          lastUpdated: "2026-12-16",
        },
      },
    );
    await executors["world_bank.get_indicator_values"]!(
      { indicator: "SP.POP.TOTL", countries: ["CAN", "HIC"], startYear: 2020, endYear: 2025 },
      context,
    );
    expect(calls.map((request) => decodeURIComponent(request.url))).toEqual([
      "https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL?format=json&mrnev=1&page=1&per_page=1000",
      "https://api.worldbank.org/v2/country/CAN;HIC/indicator/SP.POP.TOTL?format=json&date=2020:2025&page=1&per_page=1000",
    ]);
  });

  it("limits quarterly values to the years and returns nothing for years without values", async () => {
    const quarter = (date: string) => ({
      country: { id: "CA", value: "Canada" },
      countryiso3code: "CAN",
      date,
      value: 1,
    });
    const calls = stubFetch(({ url }) => {
      const limited = url.includes("2012Q1");
      const rows = (limited ? ["2013Q4", "2012Q1"] : ["2026Q2", "1995Q1"]).map(quarter);
      return Response.json([{ page: 1, pages: 1, total: rows.length }, rows]);
    });
    const run = (years: Record<string, number>) =>
      executors["world_bank.get_indicator_values"]!({ indicator: "DP.DOD.DECD.CR.PS.CD", ...years }, context);

    await expect(run({ startYear: 2012, endYear: 2013 })).resolves.toMatchObject({
      ok: true,
      output: { values: [{ date: "2013Q4" }, { date: "2012Q1" }], totalCount: 2 },
    });
    await expect(run({ startYear: 2050 })).resolves.toMatchObject({ ok: true, output: { values: [], totalCount: 0 } });
    await expect(run({ startYear: 2013, endYear: 2012 })).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(calls.map(({ url }) => new URL(url).searchParams.get("date"))).toEqual([
      "2012:2013",
      "2012Q1:2013Q4",
      "2050:2200",
      "2050Q1:2200Q4",
    ]);
  });

  it.each([
    ["quarters", "2012Q1:2013Q4", "2012Q3", "2026Q2"],
    ["months", "2012M01:2013M12", "2012M03", "2026M11"],
  ])("keeps to the years on a later page of %s", async (_unit, period, date, latest) => {
    const calls = stubFetch(({ url }) =>
      Response.json([
        { page: 2, pages: 2, total: 1024 },
        [
          {
            country: { id: "CA", value: "Canada" },
            countryiso3code: "CAN",
            date: decodeURIComponent(url).includes(period) ? date : latest,
            value: 1,
          },
        ],
      ]),
    );

    await expect(
      executors["world_bank.get_indicator_values"]!(
        { indicator: "DP.DOD.DECD.CR.PS.CD", startYear: 2012, endYear: 2013, page: 2 },
        context,
      ),
    ).resolves.toMatchObject({
      ok: true,
      output: { values: [{ date, value: 1 }], page: 2, pageCount: 2, totalCount: 1024 },
    });
    expect(calls.map(({ url }) => decodeURIComponent(new URL(url).search))).toEqual([
      "?format=json&date=2012:2013&page=2&per_page=1000",
      `?format=json&date=${period}&page=2&per_page=1000`,
    ]);
  });

  it("reports an error that comes with status 200", async () => {
    stubFetch(() =>
      Response.json([
        { message: [{ id: "120", key: "Invalid value", value: "The provided parameter value is not valid" }] },
      ]),
    );

    await expect(
      executors["world_bank.get_indicator_values"]!({ indicator: "SP.POP.TOTL", countries: ["ZZZ"] }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "The provided parameter value is not valid" },
    });
  });

  it("puts indicators whose name starts with the query first and matches in the description last", async () => {
    const row = (id: string, name: string, sourceNote: string) => ({
      id,
      name,
      sourceNote,
      topics: [{ value: "Trade " }],
    });
    stubFetch(() =>
      Response.json([
        { page: 1, pages: 1, total: 3 },
        [
          row("NE.TRD.GNFS.ZS", "Trade (% of GDP)", "Exports and imports."),
          row("TX.VAL.FUEL.ZS.UN", "Fuel exports (% of merchandise exports)", "Fuels in SITC section 3."),
          row("NE.EXP.GNFS.CD", "Exports of goods and services (current US$)", "The value of all goods."),
          row("SP.POP.TOTL", "Population, total", "All residents."),
        ],
      ]),
    );

    await expect(executors["world_bank.search_indicators"]!({ query: "exports" }, context)).resolves.toMatchObject({
      ok: true,
      output: {
        indicators: [
          { id: "NE.EXP.GNFS.CD", source: null, topics: ["Trade"] },
          { id: "TX.VAL.FUEL.ZS.UN" },
          { id: "NE.TRD.GNFS.ZS" },
        ],
        matchCount: 3,
      },
    });
  });
});
