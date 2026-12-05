import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { cronitorActions } from "./actions.ts";
import { executors } from "./executors.ts";

const updateAction = cronitorActions.find((action) => action.name === "update_monitor")!;
const updateInput = { key: "nightly-backup", type: "job", name: "Nightly database backup" };

interface RecordedRequest {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}

function credential(): Extract<ResolvedCredential, { authType: "api_key" }> {
  return {
    authType: "api_key",
    apiKey: "cronitor-secret",
    values: {},
    profile: { accountId: "cronitor", displayName: "Cronitor API Key", grantedScopes: [] },
    metadata: {},
  };
}

function executionContext(): ExecutionContext {
  const resolved = credential();
  return { getCredential: async () => resolved };
}

function mockCronitor(respond: (request: RecordedRequest) => Response): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const request: RecordedRequest = {
        method: init?.method ?? "GET",
        url: String(input),
        authorization: headers.get("authorization"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      requests.push(request);
      return respond(request);
    }),
  );
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Cronitor executors", () => {
  it("updates the existing monitor through the collection endpoint", async () => {
    const requests = mockCronitor(({ method }) =>
      method === "GET" ? Response.json({ key: updateInput.key }) : Response.json([updateInput]),
    );

    const result = await executeAction(
      updateAction,
      executors["cronitor.update_monitor"],
      updateInput,
      executionContext(),
    );

    expect(result).toEqual({ ok: true, output: { monitor: updateInput } });
    expect(requests).toMatchObject([
      { method: "GET", url: "https://cronitor.io/api/monitors/nightly-backup" },
      { method: "PUT", url: "https://cronitor.io/api/monitors", body: [updateInput] },
    ]);
  });

  it("does not upsert when the requested monitor does not exist", async () => {
    const requests = mockCronitor(({ method }) =>
      method === "GET"
        ? Response.json({ message: "Monitor not found" }, { status: 404 })
        : Response.json([updateInput]),
    );

    const result = await executeAction(
      updateAction,
      executors["cronitor.update_monitor"],
      updateInput,
      executionContext(),
    );

    expect(result).toMatchObject({ ok: false, error: { message: "Monitor not found" } });
    expect(requests.map(({ method }) => method)).toEqual(["GET"]);
  });

  it("rejects an update response containing only another monitor", async () => {
    mockCronitor(({ method }) =>
      method === "GET" ? Response.json({ key: updateInput.key }) : Response.json([{ key: "other-monitor" }]),
    );

    const result = await executeAction(
      updateAction,
      executors["cronitor.update_monitor"],
      updateInput,
      executionContext(),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { message: "Cronitor update monitor response did not include the monitor" },
    });
  });
});
