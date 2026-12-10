import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { googleSearchConsoleActions } from "./actions.ts";
import { googleSearchConsoleActionHandlers } from "./executors.ts";

const queryAction = googleSearchConsoleActions.find((action) => action.name === "query_search_analytics")!;

const baseInput = {
  siteUrl: "sc-domain:example.com",
  startDate: "2026-05-18",
  endDate: "2026-12-08",
  type: "web",
  dimensions: ["date"],
};

const { siteUrl: _siteUrl, ...baseBody } = baseInput;

async function runQuery(input: Record<string, unknown>, response: unknown) {
  let sentBody: unknown;
  const result = await googleSearchConsoleActionHandlers.query_search_analytics(input, {
    accessToken: "gsc-token",
    fetcher: async (url: string | URL | Request, init?: RequestInit) => {
      expect(new URL(url.toString()).pathname).toBe(
        "/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query",
      );
      sentBody = JSON.parse(String(init?.body));
      return Response.json(response);
    },
  } as Parameters<typeof googleSearchConsoleActionHandlers.query_search_analytics>[1]);
  return { result, sentBody };
}

describe("Google Search Console query_search_analytics", () => {
  it("accepts the generativeAi scope and the webMultimodal type", () => {
    expect(validateActionInput(queryAction, { ...baseInput, scope: "generativeAi" }).valid).toBe(true);
    expect(validateActionInput(queryAction, { ...baseInput, type: "webMultimodal", scope: "generativeAi" }).valid).toBe(
      true,
    );
    expect(validateActionInput(queryAction, { ...baseInput, scope: "aiOnly" }).valid).toBe(false);
  });

  it("sends scope to Search Console and omits the position it does not return", async () => {
    const { result, sentBody } = await runQuery(
      { ...baseInput, scope: "generativeAi" },
      { rows: [{ keys: ["2026-12-01"], clicks: 1, impressions: 12, ctr: 0.083 }] },
    );

    expect(sentBody).toEqual({ ...baseBody, scope: "generativeAi" });
    expect(result).toMatchObject({ rows: [{ keys: ["2026-12-01"], clicks: 1, impressions: 12, ctr: 0.083 }] });
    expect((result as { rows: { position?: number }[] }).rows[0].position).toBeUndefined();
  });

  it("keeps queries without scope unchanged", async () => {
    const { result, sentBody } = await runQuery(baseInput, {
      rows: [{ keys: ["2026-12-01"], clicks: 3, impressions: 40, ctr: 0.075, position: 7.2 }],
      responseAggregationType: "byProperty",
    });

    expect(sentBody).toEqual(baseBody);
    expect(result).toMatchObject({
      rows: [{ keys: ["2026-12-01"], clicks: 3, impressions: 40, ctr: 0.075, position: 7.2 }],
      responseAggregationType: "byProperty",
    });
  });

  it("keeps position 0 for Discover rows without scope", async () => {
    const { result } = await runQuery(
      { ...baseInput, type: "discover" },
      { rows: [{ keys: ["2026-12-01"], clicks: 2, impressions: 30, ctr: 0.067 }] },
    );

    expect(result).toMatchObject({
      rows: [{ keys: ["2026-12-01"], clicks: 2, impressions: 30, ctr: 0.067, position: 0 }],
    });
  });
});
