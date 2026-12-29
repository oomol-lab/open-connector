import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { linearActions } from "./actions.ts";
import { executors } from "./executors.ts";

afterEach(() => vi.unstubAllGlobals());

const context: ExecutionContext = {
  getCredential: async () => ({
    authType: "api_key",
    apiKey: "lin_api_test",
    values: { apiKey: "lin_api_test" },
    profile: { accountId: "me", displayName: "Test", grantedScopes: [] },
    metadata: {},
  }),
};

function stubIssuesResponse() {
  const fetcher = vi.fn(async () =>
    Response.json({
      data: {
        issues: {
          nodes: [{ id: "i1", identifier: "ENG-1", title: "One", updatedAt: "2026-09-25T10:00:00.000Z" }],
          pageInfo: { hasNextPage: false, endCursor: null, hasPreviousPage: false, startCursor: null },
        },
      },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

function sentVariables(fetcher: ReturnType<typeof vi.fn>) {
  const [, init] = fetcher.mock.calls[0] as [string, RequestInit];
  return JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
}

describe("linear.list_linear_issues incremental inputs", () => {
  it("forwards updated_after, include_archived and order_by to the GraphQL variables", async () => {
    const fetcher = stubIssuesResponse();
    const result = await executors["linear.list_linear_issues"]!(
      { updated_after: "2026-09-01T00:00:00Z", include_archived: true, order_by: "updatedAt", project_id: "p1" },
      context,
    );
    expect(result).toMatchObject({ ok: true, output: { issues: [{ id: "i1", identifier: "ENG-1" }] } });
    const { query, variables } = sentVariables(fetcher);
    expect(query).toContain("includeArchived: $includeArchived");
    expect(query).toContain("orderBy: $orderBy");
    expect(variables).toEqual({
      filter: { project: { id: { eq: "p1" } }, updatedAt: { gte: "2026-09-01T00:00:00Z" } },
      includeArchived: true,
      orderBy: "updatedAt",
    });
  });

  it("keeps the old defaults when the new inputs are absent", async () => {
    const fetcher = stubIssuesResponse();
    await executors["linear.list_linear_issues"]!({}, context);
    expect(sentVariables(fetcher).variables).toEqual({ includeArchived: false });
  });

  it("rejects an updated_after that is not an ISO 8601 date-time and an unknown order_by", () => {
    const action = linearActions.find((candidate) => candidate.name === "list_linear_issues")!;
    expect(validateActionInput(action, { updated_after: "2026-01-27T15:30:00Z", order_by: "updatedAt" }).valid).toBe(
      true,
    );
    expect(validateActionInput(action, { updated_after: "last week" }).valid).toBe(false);
    expect(validateActionInput(action, { order_by: "priority" }).valid).toBe(false);
  });
});

describe("linear team connections", () => {
  function stubTeamPages(field: string) {
    const pages = [
      { nodes: [{ id: `${field}-1` }], pageInfo: { hasNextPage: true, endCursor: "cursor-1" } },
      { nodes: [{ id: `${field}-2` }], pageInfo: { hasNextPage: false, endCursor: "cursor-2" } },
    ];
    const fetcher = vi.fn(async () =>
      Response.json({ data: { team: { [field]: pages[fetcher.mock.calls.length - 1] } } }),
    );
    vi.stubGlobal("fetch", fetcher);
    return fetcher;
  }

  function sentCursors(fetcher: ReturnType<typeof vi.fn>) {
    return fetcher.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)).variables);
  }

  it("reads every page of a team's cycles", async () => {
    const fetcher = stubTeamPages("cycles");
    const result = await executors["linear.get_cycles_by_team_id"]!({ team_id: "t1" }, context);
    expect(result).toMatchObject({ ok: true, output: { cycles: [{ id: "cycles-1" }, { id: "cycles-2" }] } });
    expect(sentCursors(fetcher)).toEqual([{ id: "t1" }, { id: "t1", after: "cursor-1" }]);
  });

  it("reads every page of a team's labels", async () => {
    const fetcher = stubTeamPages("labels");
    const result = await executors["linear.list_linear_labels"]!({ team_id: "t1" }, context);
    expect(result).toMatchObject({ ok: true, output: { labels: [{ id: "labels-1" }, { id: "labels-2" }] } });
    expect(sentCursors(fetcher)).toEqual([{ id: "t1" }, { id: "t1", after: "cursor-1" }]);
  });

  it("reads every page of a team's workflow states", async () => {
    const fetcher = stubTeamPages("states");
    const result = await executors["linear.list_linear_states"]!({ team_id: "t1" }, context);
    expect(result).toMatchObject({ ok: true, output: { states: [{ id: "states-1" }, { id: "states-2" }] } });
    expect(sentCursors(fetcher)).toEqual([{ id: "t1" }, { id: "t1", after: "cursor-1" }]);
  });

  it("still reports a team that does not exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ data: { team: null } })),
    );
    const result = await executors["linear.get_cycles_by_team_id"]!({ team_id: "missing" }, context);
    expect(result).toMatchObject({ ok: false });
  });
});
