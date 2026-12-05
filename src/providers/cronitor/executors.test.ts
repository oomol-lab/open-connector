import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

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
  it("updates a monitor through the collection upsert endpoint", async () => {
    const requests = mockCronitor(() =>
      Response.json([{ key: "nightly-backup", type: "job", name: "Nightly database backup" }]),
    );

    const result = await executors["cronitor.update_monitor"]!(
      { key: "nightly-backup", name: "Nightly database backup" },
      executionContext(),
    );

    expect(result).toEqual({
      ok: true,
      output: { monitor: { key: "nightly-backup", type: "job", name: "Nightly database backup" } },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("PUT");
    expect(requests[0]!.url).toBe("https://cronitor.io/api/monitors");
    expect(requests[0]!.body).toEqual([{ key: "nightly-backup", name: "Nightly database backup" }]);
  });

  it("rejects an update that only supplies the monitor key", async () => {
    const requests = mockCronitor(() => Response.json([]));

    const result = await executors["cronitor.update_monitor"]!({ key: "nightly-backup" }, executionContext());

    expect(result).toMatchObject({
      ok: false,
      error: { message: "At least one monitor update field must be provided." },
    });
    expect(requests).toHaveLength(0);
  });
});
