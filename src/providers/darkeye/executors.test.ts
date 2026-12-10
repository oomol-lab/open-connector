import type { ExecutionContext, ExecutionResult, ResolvedCredential } from "../../core/types.ts";

import { describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

function contextWith(values: Record<string, string>): ExecutionContext {
  const credential: Extract<ResolvedCredential, { authType: "custom_credential" }> = {
    authType: "custom_credential",
    values,
    profile: { accountId: "darkeye", displayName: "DarkEye", grantedScopes: [] },
    metadata: {},
  };
  return { getCredential: async () => credential };
}

const bothKeys = contextWith({ hibrApiKey: "hibr-key", breachHouseApiKey: "bh-key" });
const hibrOnly = contextWith({ hibrApiKey: "hibr-key" });
const breachHouseOnly = contextWith({ breachHouseApiKey: "bh-key" });

function stubFetch(handler: (url: URL, headers: Headers) => Response): ReturnType<typeof vi.fn> {
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
    handler(new URL(url.toString()), new Headers(init?.headers)),
  );
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function hibrListing(id: string, title: string): Record<string, unknown> {
  return {
    "Identities Found": 12,
    "country": "US",
    "discovered": "2024-12-16 21:07:57.040833",
    "group_name": "play",
    "id": id,
    "id_source": id,
    "indexed": "2025-07-11T00:33:13.072665",
    "post_title": title,
    "post_url": "http://example.onion/id=1",
    "website": "example.com",
  };
}

function breachHouseBody(sections: Partial<Record<string, unknown[]>>, totals: Record<string, number> = {}): unknown {
  const body: Record<string, unknown> = {};
  for (const section of ["breaches", "leads", "ransomware", "stealers"]) {
    const results = sections[section] ?? [];
    body[section] = { results, total: totals[section] ?? results.length };
  }
  return body;
}

async function run(
  action: string,
  input: Record<string, unknown>,
  context: ExecutionContext = bothKeys,
): Promise<ExecutionResult> {
  return executors[`darkeye.${action}`]!(input, context);
}

describe("DarkEye executors", () => {
  it("searches both products with their own bearer keys and tags each record with product and category", async () => {
    const fetcher = stubFetch((url, headers) => {
      if (url.host === "haveibeenransom.com") {
        expect(headers.get("authorization")).toBe("Bearer hibr-key");
        expect(url.pathname).toBe("/api/metadata/email/bob%40example.com/1");
        const dataset = url.searchParams.get("dataset");
        return Response.json({
          success: true,
          results: [hibrListing(dataset === "ransomware" ? "r1" : "b1", `${dataset} listing`)],
          pagination: { current_page: 1, total_pages: 1, total_sources: 1, has_next: false, has_previous: false },
        });
      }
      expect(headers.get("authorization")).toBe("Bearer bh-key");
      expect(url.pathname).toBe("/api/v1/search");
      expect(Object.fromEntries(url.searchParams)).toEqual({ q: "bob@example.com", limit: "25" });
      return Response.json(
        breachHouseBody({
          ransomware: [{ id: 42, post_title: "Acme", group_name: "qilin", post_url: null }],
          stealers: [{ id: "s1", post_title: "Stealer packet" }],
        }),
      );
    });

    const result = await run("search_exposure", { query: "Bob@Example.com" });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result.ok).toBe(true);
    const output = result.output as Record<string, unknown>;
    expect(output.query).toBe("bob@example.com");
    expect(output.queryType).toBe("email");
    expect((output.records as Record<string, unknown>[]).map((r) => [r.product, r.category, r.id, r.title])).toEqual([
      ["HaveIBeenRansom", "ransomware", "r1", "ransomware listing"],
      ["HaveIBeenRansom", "breach", "b1", "breach listing"],
      ["Breach House", "ransomware", "42", "Acme"],
      ["Breach House", "stealer", "s1", "Stealer packet"],
    ]);
    expect(output.products).toEqual([
      { product: "HaveIBeenRansom", status: "ok", truncated: false, error: null },
      { product: "Breach House", status: "ok", truncated: false, error: null },
    ]);
  });

  it("skips the product that has no key and flags a truncated page", async () => {
    const fetcher = stubFetch((url) => {
      expect(url.host).toBe("haveibeenransom.com");
      return Response.json({
        results: [hibrListing("x", "Example")],
        pagination: { current_page: 1, total_pages: 3, total_sources: 45, has_next: true },
      });
    });

    const result = await run("search_exposure", { query: "example.com", maxPages: 2 }, hibrOnly);

    // Two datasets, two pages each, because every page reports another one.
    expect(fetcher).toHaveBeenCalledTimes(4);
    const output = result.output as Record<string, unknown>;
    expect(output.queryType).toBe("domain");
    expect(output.products).toEqual([
      { product: "HaveIBeenRansom", status: "ok", truncated: true, error: null },
      { product: "Breach House", status: "skipped", truncated: false, error: null },
    ]);
  });

  it("keeps the answer of one product when the other fails, and raises when every product fails", async () => {
    stubFetch((url) =>
      url.host === "breach.house"
        ? Response.json({ error: "invalid_token", message: "Token unknown or revoked." }, { status: 401 })
        : Response.json({ results: [], pagination: { has_next: false } }),
    );
    const partial = await run("search_exposure", { query: "example.com" });
    expect(partial.ok).toBe(true);
    expect((partial.output as Record<string, unknown>).products).toEqual([
      { product: "HaveIBeenRansom", status: "ok", truncated: false, error: null },
      { product: "Breach House", status: "failed", truncated: false, error: "Token unknown or revoked." },
    ]);

    const failed = await run("search_exposure", { query: "example.com" }, breachHouseOnly);
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatchObject({ message: "Token unknown or revoked." });
  });

  it("rejects a query that is neither an email address nor a domain", async () => {
    const fetcher = stubFetch(() => Response.json({}));
    const result = await run("search_exposure", { query: "not a domain" });
    expect(result.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("searches HaveIBeenRansom metadata by several fields, dataset and page", async () => {
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/metadata/email,username/bob%40example.com/2");
      expect(url.searchParams.get("dataset")).toBe("breach");
      return Response.json({
        results: [hibrListing("b1", "Breach one")],
        pagination: { current_page: 2, total_pages: 3, total_sources: 45, has_next: true, has_previous: true },
      });
    });
    const result = await run(
      "hibr_search_metadata",
      { fields: ["email", "username"], term: "bob@example.com", dataset: "breach", page: 2 },
      hibrOnly,
    );
    expect(result.output).toMatchObject({
      records: [{ product: "HaveIBeenRansom", category: "breach", id: "b1", identitiesFound: 12 }],
      currentPage: 2,
      totalPages: 3,
      totalSources: 45,
      hasNext: true,
    });
  });

  it("needs the key of the product an action belongs to", async () => {
    const fetcher = stubFetch(() => Response.json({}));
    const hibr = await run("hibr_search_metadata", { fields: ["email"], term: "a@b.co" }, breachHouseOnly);
    const breachHouse = await run("breach_house_search", { query: "acme" }, hibrOnly);
    expect(hibr.ok).toBe(false);
    expect(hibr.error).toMatchObject({ message: expect.stringContaining("HaveIBeenRansom API key") });
    expect(breachHouse.ok).toBe(false);
    expect(breachHouse.error).toMatchObject({ message: expect.stringContaining("Breach House API key") });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("searches full HaveIBeenRansom records on the dataset endpoint and returns the cursor as text", async () => {
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/fullransom/domain/example.com/11111");
      expect(Object.fromEntries(url.searchParams)).toEqual({ search_after: "A:eyJpIjozfQ", sort: "date_desc" });
      return Response.json({
        success: true,
        data: [{ email: "a@example.com", source_metadata: { group_name: "play" } }],
        has_next_page: true,
        search_after: 253941,
        total_hits: 325478,
      });
    });
    const result = await run(
      "hibr_search_records",
      {
        fields: ["domain"],
        term: "example.com",
        dataset: "ransomware",
        idSource: "11111",
        searchAfter: "A:eyJpIjozfQ",
        sort: "date_desc",
      },
      hibrOnly,
    );
    expect(result.output).toEqual({
      items: [
        {
          product: "HaveIBeenRansom",
          category: "ransomware",
          record: { email: "a@example.com", source_metadata: { group_name: "play" } },
        },
      ],
      hasNextPage: true,
      searchAfter: "253941",
      totalHits: 325478,
    });
  });

  it("uses fulldata for the combined dataset", async () => {
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/fulldata/email/a%40example.com");
      return Response.json({ data: [{ email: "a@example.com" }], has_next_page: false, total_hits: 1 });
    });
    const result = await run("hibr_search_records", { fields: ["email"], term: "a@example.com" }, hibrOnly);
    expect(result.output).toMatchObject({ items: [{ category: "combined" }], searchAfter: null, hasNextPage: false });
  });

  it("reads each stealer search mode from its own array", async () => {
    stubFetch((url) =>
      url.pathname.endsWith("/country/AU")
        ? Response.json({
            mode: "stealers",
            data: [{ filename: "HWID 1", count: 1, documents: [] }],
            total_hits: 5821,
            search_after: 1024,
            has_next_page: true,
          })
        : Response.json({
            mode: "fragments",
            matches: [{ URL: "https://login.example.com", USER: "a@example.com", Filename: "HWID 1" }],
            total_docs: 14356,
            has_next_page: false,
          }),
    );
    const fragments = await run("hibr_search_stealers", { fields: ["domain"], term: "example.com" }, hibrOnly);
    expect(fragments.output).toMatchObject({
      mode: "fragments",
      items: [{ product: "HaveIBeenRansom", category: "stealer", record: { USER: "a@example.com" } }],
      totalHits: 14356,
      searchAfter: null,
    });
    const machines = await run("hibr_search_stealers", { fields: ["country"], term: "AU" }, hibrOnly);
    expect(machines.output).toMatchObject({
      mode: "stealers",
      totalHits: 5821,
      searchAfter: "1024",
      hasNextPage: true,
    });
  });

  it("rejects a stealer response whose mode is unknown", async () => {
    stubFetch(() => Response.json({ mode: "other", data: [] }));
    const result = await run("hibr_search_stealers", { fields: ["email"], term: "a@example.com" }, hibrOnly);
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ message: expect.stringContaining("unknown stealer search mode") });
  });

  it("reads the HaveIBeenRansom domain overview and its demo flag", async () => {
    stubFetch((url) => {
      expect(url.pathname).toBe("/api/domain_overview/example.com");
      return Response.json({
        domain: "example.com",
        is_demo: true,
        exposures: { breaches: { count: 540 } },
        total_exposures: 4462,
      });
    });
    const result = await run("hibr_domain_overview", { domain: "example.com" }, hibrOnly);
    expect(result.output).toEqual({
      domain: "example.com",
      isDemo: true,
      totalExposures: 4462,
      exposures: { breaches: { count: 540 } },
    });
  });

  it("searches Breach House with the limit and reports totals per category", async () => {
    stubFetch((url) => {
      expect(Object.fromEntries(url.searchParams)).toEqual({ q: "acme", limit: "5" });
      return Response.json(
        breachHouseBody(
          { breaches: [{ id: "4567e617dcc4", post_title: "Acme dump", post_url: null, post_url_locked: true }] },
          { breaches: 9 },
        ),
      );
    });
    const result = await run("breach_house_search", { query: "acme", limit: 5 }, breachHouseOnly);
    expect(result.output).toMatchObject({
      records: [{ product: "Breach House", category: "breach", id: "4567e617dcc4", postUrl: null }],
      totals: { ransomware: 0, breaches: 9, leads: 0, stealers: 0 },
    });
  });

  it("rejects a Breach House search response without the documented sections", async () => {
    stubFetch(() => Response.json({ breaches: { results: [], total: 0 } }));
    const result = await run("breach_house_search", { query: "acme" }, breachHouseOnly);
    expect(result.ok).toBe(false);
  });

  it("gets one Breach House record by category and id", async () => {
    stubFetch((url, headers) => {
      expect(url.pathname).toBe("/api/v1/ransomware/wAmZhughls2y");
      expect(headers.get("authorization")).toBe("Bearer bh-key");
      return Response.json({ id: 12345, victim_id: "wAmZhughls2y", post_title: "Banco" });
    });
    const result = await run(
      "breach_house_get_record",
      { category: "ransomware", id: "wAmZhughls2y" },
      breachHouseOnly,
    );
    expect(result.output).toEqual({
      item: {
        product: "Breach House",
        category: "ransomware",
        record: { id: 12345, victim_id: "wAmZhughls2y", post_title: "Banco" },
      },
    });
  });

  it("maps a provider error status to the action error", async () => {
    stubFetch(() => Response.json({ error: "missing_q" }, { status: 400 }));
    const result = await run("breach_house_get_record", { category: "leads", id: "1" }, breachHouseOnly);
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ message: "missing_q" });
  });

  it("requires at least one key in the credential and in the validator", async () => {
    const result = await run("breach_house_search", { query: "acme" }, contextWith({}));
    expect(result.ok).toBe(false);
    await expect(credentialValidators.customCredential!({ values: {} }, {} as never)).rejects.toThrow(
      "Add a HaveIBeenRansom or a Breach House API key.",
    );
    const validated = await credentialValidators.customCredential!({ values: { breachHouseApiKey: "k" } }, {} as never);
    expect(validated).toMatchObject({ profile: { displayName: "DarkEye (Breach House)" } });
  });
});
