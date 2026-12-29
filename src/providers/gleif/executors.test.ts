import { beforeEach, describe, expect, it } from "vitest";
import { setupProviderFetchTest, stubFetch } from "../provider-test-fetch.ts";
import { executors } from "./executors.ts";

const context = { getCredential: async () => undefined };
const parentLei = "HWUPKR0MPOU8FGXBT394";
const childLei = "2549008YU9EOMHFUA249";

const record = (lei: string, name: string, relationships = {}) => ({
  attributes: { lei, entity: { legalName: { name }, creationDate: "1977-01-03T00:00:00Z" } },
  relationships,
});

beforeEach(setupProviderFetchTest);

describe("GLEIF", () => {
  it("returns the parent or the reason why there is none", async () => {
    const calls = stubFetch(({ url }) => {
      if (url.endsWith("/direct-parent")) {
        return Response.json({ data: record(parentLei, "Apple Inc.") });
      }
      if (url.endsWith("/ultimate-parent-reporting-exception")) {
        return Response.json({ data: { attributes: { reason: "NATURAL_PERSONS" } } });
      }
      return Response.json({
        data: record(childLei, "Example Ltd.", {
          "direct-parent": { links: { "lei-record": "https://example.com" } },
          "ultimate-parent": { links: { "reporting-exception": "https://example.com" } },
        }),
      });
    });

    await expect(executors["gleif.get_parents"]!({ lei: childLei }, context)).resolves.toMatchObject({
      ok: true,
      output: {
        directParent: { entity: { lei: parentLei, legalName: "Apple Inc.", createdOn: "1977-01-03" }, reason: null },
        ultimateParent: { entity: null, reason: "NATURAL_PERSONS" },
      },
    });
    expect(calls).toHaveLength(3);
  });

  it("returns neither for a branch, which reports no parent", async () => {
    const calls = stubFetch(() => Response.json({ data: record(childLei, "Example Bank, Toronto Branch") }));

    await expect(executors["gleif.get_parents"]!({ lei: childLei }, context)).resolves.toEqual({
      ok: true,
      output: { directParent: { entity: null, reason: null }, ultimateParent: { entity: null, reason: null } },
    });
    expect(calls).toHaveLength(1);
  });

  it("does not let punctuation change the filter", async () => {
    const calls = stubFetch(() =>
      Response.json({ data: [], meta: { pagination: { currentPage: 1, lastPage: 1, total: 0 } } }),
    );

    await expect(
      executors["gleif.search_entities"]!({ name: "!Rakuten Mobile, Inc." }, context),
    ).resolves.toMatchObject({ ok: true, output: { entities: [], page: 1, pageCount: 1, totalCount: 0 } });
    expect(new URL(calls[0]!.url).searchParams.get("filter[entity.names]")).toBe(" Rakuten Mobile  Inc.");
  });

  it("looks up a BIC of eight characters as the head office", async () => {
    const calls = stubFetch(() => Response.json({ data: [record(parentLei, "Apple Inc.")] }));

    for (const value of ["ROYCCAT2", "!ROYCGB2LCLS"]) {
      await expect(executors["gleif.find_by_identifier"]!({ type: "bic", value }, context)).resolves.toMatchObject({
        ok: true,
        output: { entities: [{ lei: parentLei }] },
      });
    }
    expect(calls.map((request) => new URL(request.url).searchParams.get("filter[bic]"))).toEqual([
      "ROYCCAT2XXX",
      "ROYCGB2LCLS",
    ]);
  });
});
