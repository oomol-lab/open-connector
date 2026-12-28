import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { secEdgarActions } from "./actions.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

const values = { name: "Example Company", email: "admin@example.com" };
const context: ExecutionContext = {
  getCredential: async () => ({
    authType: "custom_credential",
    values,
    profile: { accountId: values.email, displayName: values.name, grantedScopes: [] },
    metadata: {},
  }),
};

function stubFetch(body: unknown, status = 200) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function run(name: string, input: Record<string, unknown>) {
  return executors[`sec_edgar.${name}`]!(input, context);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SEC EDGAR", () => {
  it("names the caller in the User-Agent header of actions and proxy requests", async () => {
    const fetch = stubFetch({ name: "Apple Inc.", tickers: ["AAPL"], exchanges: ["Nasdaq"], fiscalYearEnd: "0925" });

    await expect(run("get_company", { cik: "0000320193" })).resolves.toMatchObject({
      ok: true,
      output: {
        company: { cik: "320193", listings: [{ ticker: "AAPL", exchange: "Nasdaq" }], fiscalYearEnd: "09-25" },
      },
    });
    await proxy({ method: "GET", endpoint: "/submissions/CIK0000320193.json" }, context);

    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetch.mock.calls) {
      expect(String(url)).toBe("https://data.sec.gov/submissions/CIK0000320193.json");
      expect(new Headers(init?.headers).get("user-agent")).toBe("Example Company admin@example.com");
    }
  });

  it("puts an exact ticker match before name matches and accepts a dot in share classes", async () => {
    stubFetch({
      fields: ["cik", "name", "ticker", "exchange"],
      data: [
        [1045810, "NVIDIA CORP", "NVDA", "Nasdaq"],
        [1403161, "VISA INC.", "V", "NYSE"],
        [1067983, "BERKSHIRE HATHAWAY INC", "BRK-B", "NYSE"],
        [1834261, "Core Specialty Insurance Holdings, Inc.", null, null],
      ],
    });

    await expect(run("search_companies", { query: "v" })).resolves.toMatchObject({
      output: { companies: [{ cik: "1403161", ticker: "V" }, { ticker: "NVDA" }], matchCount: 2 },
    });
    await expect(run("search_companies", { query: "brk.b" })).resolves.toMatchObject({
      output: { companies: [{ cik: "1067983" }], matchCount: 1 },
    });
  });

  it("turns the column arrays into filings with links and filters them", async () => {
    stubFetch({
      filings: {
        recent: {
          accessionNumber: ["0001140361-26-042798", "0000320193-26-000026", "9999999995-19-001096"],
          form: ["8-K", "10-K", "EFFECT"],
          filingDate: ["2026-11-09", "2026-11-03", "2019-05-10"],
          reportDate: ["2026-11-05", "2026-09-26", ""],
          items: ["8.01,9.01", "", "S-4,,2019-05-10 16:00:00"],
          primaryDocument: ["ef20085077_8k.htm", "aapl-20260926.htm", ""],
        },
        files: [
          {
            name: "CIK0000320193-submissions-001.json",
            filingCount: 1293,
            filingFrom: "1994-01-26",
            filingTo: "2015-10-28",
          },
        ],
      },
    });

    await expect(run("list_filings", { cik: "320193" })).resolves.toMatchObject({
      output: {
        filings: [
          { form: "8-K", items: ["8.01", "9.01"] },
          { form: "10-K", items: [] },
          { form: "EFFECT", items: ["S-4", "2019-05-10 16:00:00"], reportDate: null, documentUrl: null },
        ],
        olderFiles: [{ name: "CIK0000320193-submissions-001.json", filedTo: "2015-10-28" }],
      },
    });
    await expect(
      run("list_filings", { cik: "320193", forms: ["10-K"], filedFrom: "2026-01-01", filedTo: "2026-11-03" }),
    ).resolves.toMatchObject({
      output: {
        filings: [
          {
            documentUrl: "https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl-20260926.htm",
            indexUrl:
              "https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/0000320193-26-000026-index.htm",
          },
        ],
        matchCount: 1,
      },
    });
  });

  it("does not read an older part of the history of another company", async () => {
    const fetch = stubFetch({});

    await expect(
      run("list_filings", { cik: "789019", olderFile: "CIK0000320193-submissions-001.json" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns values newest first and leaves out repeats when one per period is asked for", async () => {
    const filing = { accn: "0000320193-26-000020", fy: 2026, fp: "Q3", form: "10-Q", filed: "2026-07-31" };
    stubFetch({
      entityName: "Apple Inc.",
      units: {
        USD: [
          { ...filing, start: "2025-12-28", end: "2026-03-28", val: 29578000000, frame: "CY2026Q1" },
          { ...filing, start: "2025-09-28", end: "2026-06-27", val: 101464000000 },
          { ...filing, start: "2026-03-29", end: "2026-06-27", val: 29789000000, frame: "CY2026Q2" },
        ],
      },
    });

    const input = { cik: "320193", tag: "NetIncomeLoss" };
    await expect(run("get_company_concept", input)).resolves.toMatchObject({ output: { matchCount: 3 } });
    await expect(run("get_company_concept", { ...input, onePerPeriod: true })).resolves.toMatchObject({
      output: {
        facts: [
          { value: 29789000000, unit: "USD", frame: "CY2026Q2" },
          { value: 29578000000, unit: "USD", frame: "CY2026Q1" },
        ],
        matchCount: 2,
      },
    });
  });

  it("sorts the companies of a period by value and names compound units the way frames do", async () => {
    const row = { accn: "0000320193-26-000026", loc: "US-CA", start: "2025-01-01", end: "2025-12-31" };
    const fetch = stubFetch({
      data: [
        { ...row, cik: 1, entityName: "Low", val: -2.5 },
        { ...row, cik: 2, entityName: "High", val: 7.49 },
      ],
    });

    const input = { tag: "EarningsPerShareDiluted", unit: "USD/shares", period: "CY2025" };
    await expect(run("get_frame", input)).resolves.toMatchObject({
      output: { companies: [{ companyName: "High" }, { companyName: "Low" }] },
    });
    await expect(run("get_frame", { ...input, order: "smallest", limit: 1 })).resolves.toMatchObject({
      output: { companies: [{ cik: "1", value: -2.5 }], matchCount: 2 },
    });
    expect(String(fetch.mock.calls[0]![0])).toBe(
      "https://data.sec.gov/api/xbrl/frames/us-gaap/EarningsPerShareDiluted/USD-per-shares/CY2025.json",
    );
  });

  it("reads the file of a large company on Cloudflare Workers too", async () => {
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    vi.resetModules();
    const { executors: workerExecutors } = await import("./executors.ts");
    const amounts = Array.from({ length: 50_000 }, (_, index) => ({
      end: "2025-12-31",
      val: index,
      accn: "0000789019-26-000001",
      form: "10-K",
      filed: "2026-01-28",
    }));
    const facts = { "us-gaap": { Assets: { label: "Assets", units: { USD: amounts } } } };
    expect(JSON.stringify(facts).length).toBeGreaterThan(4 * 1024 * 1024);
    stubFetch({ entityName: "MICROSOFT CORP", facts });

    await expect(
      workerExecutors["sec_edgar.list_company_concepts"]!({ cik: "789019" }, context),
    ).resolves.toMatchObject({ ok: true, output: { concepts: [{ tag: "Assets", factCount: 50_000 }] } });
  });

  it("requires the CIK in every action about one company", () => {
    const actions = secEdgarActions.filter((action) =>
      Object.keys(action.inputSchema.properties ?? {}).includes("cik"),
    );

    expect(actions).toHaveLength(4);
    for (const action of actions) {
      expect(action.inputSchema).toMatchObject({ required: expect.arrayContaining(["cik"]) });
    }
  });

  it("accepts every taxonomy that list_company_concepts can return", () => {
    const action = secEdgarActions.find((action) => action.name === "get_company_concept")!;

    expect(validateActionInput(action, { cik: "789019", taxonomy: "ecd", tag: "PeoTotalCompAmt" }).valid).toBe(true);
  });

  it("does not report the contact as a verified account", async () => {
    const fetcher = stubFetch({ entityName: "Apple Inc." });

    await expect(credentialValidators.customCredential!({ values }, { fetcher })).resolves.toEqual({
      profile: { displayName: "Example Company" },
      metadata: { apiBaseUrl: "https://data.sec.gov" },
    });
  });

  it("explains a missing figure and a refused request", async () => {
    stubFetch({}, 404);
    await expect(run("get_company_concept", { cik: "320193", tag: "NotATag" })).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Use list_company_concepts"), details: { status: 404 } },
    });

    stubFetch({}, 403);
    await expect(run("get_company", { cik: "320193" })).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: expect.stringContaining("Check the name and email") },
    });
    await expect(credentialValidators.customCredential!({ values }, { fetcher: fetch })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      credentialValidators.customCredential!({ values: { ...values, email: "nobody" } }, { fetcher: fetch }),
    ).rejects.toThrow("email must be a valid email address");
  });
});
