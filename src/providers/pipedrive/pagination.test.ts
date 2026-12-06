import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "pd-token",
  values: {},
  profile: { accountId: "8", displayName: "Bob", grantedScopes: [] },
  metadata: {},
};

const context = {
  getCredential: async () => apiKeyCredential,
} as unknown as ExecutionContext;

function stubJsonOnce(payload: unknown) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(payload));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function requestedUrl(fetcher: ReturnType<typeof stubJsonOnce>): URL {
  return new URL(String(fetcher.mock.calls[0]![0]));
}

afterEach(() => vi.unstubAllGlobals());

describe("Pipedrive v2 pagination", () => {
  it("reads the next cursor from additional_data on a list response", async () => {
    const fetcher = stubJsonOnce({
      success: true,
      data: [{ id: 1, name: "Jane Doe" }],
      additional_data: { next_cursor: "cursor-2" },
    });

    await expect(
      executors["pipedrive.list_persons"]!({ limit: 1, cursor: "cursor-1" }, context),
    ).resolves.toMatchObject({
      output: { persons: [{ id: 1, name: "Jane Doe" }], nextCursor: "cursor-2" },
    });

    const url = requestedUrl(fetcher);
    expect(url.pathname).toBe("/api/v2/persons");
    expect(url.searchParams.get("limit")).toBe("1");
    expect(url.searchParams.get("cursor")).toBe("cursor-1");
  });

  it("reads the next cursor from additional_data on a search response", async () => {
    stubJsonOnce({
      success: true,
      data: { items: [{ result_score: 0.5, item: { id: 1, type: "person" } }] },
      additional_data: { next_cursor: "cursor-3" },
    });

    await expect(executors["pipedrive.search_persons"]!({ term: "jane" }, context)).resolves.toMatchObject({
      output: { nextCursor: "cursor-3" },
    });
  });

  it("reports no cursor when Pipedrive has reached the last page", async () => {
    stubJsonOnce({ success: true, data: [], additional_data: { next_cursor: null } });

    await expect(executors["pipedrive.list_deals"]!({}, context)).resolves.toMatchObject({
      output: { deals: [], nextCursor: null },
    });
  });
});
