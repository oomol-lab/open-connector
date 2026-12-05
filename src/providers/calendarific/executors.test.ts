import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "calendarific-key",
  values: {},
  profile: { accountId: "calendarific", displayName: "Calendarific API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(null);
});

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
});

describe("Calendarific holidays", () => {
  it("reads the documented primary_type instead of the first type entry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          meta: { code: 200 },
          response: {
            holidays: [
              {
                name: "Labor Day",
                description: "Labor Day is a federal holiday in the United States.",
                date: { iso: "2026-09-07", datetime: { year: 2026, month: 9, day: 7 } },
                type: ["National holiday"],
                primary_type: "Federal Holiday",
                locations: "All",
                states: "All",
              },
            ],
          },
        }),
      ),
    );

    const result = await executors["calendarific.get_holidays"]!({ country: "US", year: 2026 }, context);

    expect(result).toMatchObject({
      ok: true,
      output: { holidays: [{ name: "Labor Day", primaryType: "Federal Holiday" }] },
    });
  });
});
