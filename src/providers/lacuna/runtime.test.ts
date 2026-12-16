import type { Schema } from "@cfworker/json-schema";

import { Validator } from "@cfworker/json-schema";
import { describe, expect, it, vi } from "vitest";
import { lacunaActions } from "./actions.ts";
import { lacunaActionHandlers, lacunaBaseUrl } from "./runtime.ts";

describe("Lacuna search contract", () => {
  const searchAction = lacunaActions.find((action) => action.name === "search")!;

  // Made-up pages shaped like Lacuna's /api/v1/search responses: the default `all` search mixes in
  // linked code and dataset resources, benchmarks, and venues whose `year` is null, and
  // typed searches can add `exact_match_type` or `partial_match` beside the results.
  it.each([
    [
      "resource and benchmark results and venues without a year",
      { query: "transformer" },
      {
        query: "transformer",
        type_filter: "all",
        total_results: 4,
        results: [
          { type: "paper", id: "art_example", score: 12.5, url: "/work/example-paper", title: "Example", year: 2024 },
          {
            type: "resource",
            id: "art_resource",
            score: 9.1,
            url: "https://github.com/example/transformer",
            title: "example/transformer",
            resource_kind: "codebase",
          },
          {
            type: "benchmark",
            id: "bmk_example",
            score: 8.4,
            url: "/benchmark/example",
            title: "Example",
            name: "Example",
          },
          { type: "venue", id: "venue_example", score: 3.2, url: "/venue/example", name: "Example", year: null },
        ],
      },
    ],
    [
      "an exact match type",
      { query: "example venue", searchType: "venue" },
      {
        query: "example venue",
        type_filter: "venue",
        total_results: 1,
        exact_match_type: "venue",
        results: [{ type: "venue", id: "venue_example", score: 3.2, url: "/venue/example", name: "Example venue" }],
      },
    ],
    [
      "a partial match flag",
      { query: "example topic", searchType: "author" },
      {
        query: "example topic",
        type_filter: "author",
        total_results: 1,
        partial_match: true,
        results: [
          { type: "author", id: "aut_example", score: 1.5, url: "/author/example/aut_example", name: "Example" },
        ],
      },
    ],
  ])("accepts %s", async (_title, input, body) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
    const output = await lacunaActionHandlers.search(input, { fetcher });

    expect(new Validator(searchAction.outputSchema as Schema, "2020-12", false).validate(output).errors).toEqual([]);
  });
});

describe("Lacuna full-view routing", () => {
  it("maps full direction, author, and hypothesis routes from Lacuna URLs", async () => {
    const fetcher = vi.fn<typeof fetch>(async (request) => {
      const url = new URL(String(request));
      if (url.pathname === "/api/v1/clusters/91") return Response.json({ type: "direction", id: 91 });
      if (url.pathname === "/api/v1/context/author/aut_example") {
        expect(Object.fromEntries(url.searchParams)).toEqual({ include_neighbors: "true" });
        return Response.json({ type: "author", id: "aut_example" });
      }
      if (url.pathname === "/api/v1/hypotheses/db4199b6b8055f3e") {
        return Response.json({ type: "hypothesis", id: "db4199b6b8055f3e" });
      }
      throw new Error(`Unexpected Lacuna path: ${url.pathname}`);
    });

    await expect(
      lacunaActionHandlers.get_direction(
        { directionIdOrUrl: `${lacunaBaseUrl}/direction/example/91`, view: "full" },
        { fetcher },
      ),
    ).resolves.toMatchObject({ cluster_id: 91 });
    await expect(
      lacunaActionHandlers.get_author_context(
        { authorIdOrUrl: `${lacunaBaseUrl}/author/example/aut_example`, view: "full", includeNeighbors: true },
        { fetcher },
      ),
    ).resolves.toMatchObject({ author_id: "aut_example" });
    await expect(
      lacunaActionHandlers.get_hypothesis(
        {
          hypothesisIdOrUrl: `${lacunaBaseUrl}/hypothesis/spectral-hydrodynamics-of-heteropolymer-folding-DB4199B6B8055F3E`,
          view: "full",
        },
        { fetcher },
      ),
    ).resolves.toMatchObject({ hypothesis_id: "db4199b6b8055f3e" });
  });
});
