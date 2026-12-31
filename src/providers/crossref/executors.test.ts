import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const context: ExecutionContext = { getCredential: async () => ({ authType: "no_auth" }) };

beforeEach(() => {
  vi.stubEnv("OOMOL_CONNECT_ENCRYPTION_KEY", "test-encryption-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Crossref", () => {
  it.each([
    ["match_reference", { reference: "Example reference" }, { rows: "5" }],
    [
      "list_changed_works",
      { fromDate: "2024-01-01", untilDate: "2024-01-02" },
      { filter: "from-index-date:2024-01-01,until-index-date:2024-01-02", rows: "100", cursor: "*" },
    ],
  ])("sends the advertised defaults for %s", async (name, input, query) => {
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual(expect.objectContaining(query));
      return Response.json({ status: "ok", message: { "items": [], "total-results": 1, "next-cursor": "upstream" } });
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(executors[`crossref.${name}`]!(input, context)).resolves.toMatchObject({ ok: true });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("returns a next page cursor for changed works when no cursor is given", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) =>
        Response.json({
          status: "ok",
          message: {
            "items": [],
            // Crossref only returns a next cursor when the request asked for one.
            "next-cursor": new URL(String(url)).searchParams.has("cursor") ? "upstream" : undefined,
          },
        }),
      ),
    );

    await expect(
      executors["crossref.list_changed_works"]!({ fromDate: "2024-01-01", untilDate: "2024-01-02" }, context),
    ).resolves.toMatchObject({ ok: true, output: { meta: { nextCursor: expect.any(String) } } });
  });

  it("still lists changed works without a cursor signing key", async () => {
    vi.stubEnv("OOMOL_CONNECT_ENCRYPTION_KEY", "");
    const fetcher = vi.fn(async (url: string | URL | Request) =>
      Response.json({
        status: "ok",
        message: {
          "items": [],
          "next-cursor": new URL(String(url)).searchParams.has("cursor") ? "upstream" : undefined,
        },
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["crossref.list_changed_works"]!({ fromDate: "2024-01-01", untilDate: "2024-01-02" }, context),
    ).resolves.toMatchObject({ ok: true, output: { meta: { nextCursor: null } } });
  });

  it("exports BibTeX when no citation format is given", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("@article{example}")),
    );

    await expect(
      executors["crossref.export_work_citation"]!({ doi: "10.1038/nature14539" }, context),
    ).resolves.toMatchObject({ ok: true, output: { format: "bibtex", content: "@article{example}" } });
  });

  it("reports a public pool 429 as rate_limited, not as a credential failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 429 })),
    );

    await expect(executors["crossref.get_work"]!({ doi: "10.1038/nature14539" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { status: 429 } },
    });
  });
});
