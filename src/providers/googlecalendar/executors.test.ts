import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "../../core/execution.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { provider } from "./definition.ts";
import { executors } from "./executors.ts";

const credential: ResolvedCredential = {
  authType: "oauth2",
  accessToken: "fixture-token",
  tokenType: "Bearer",
  profile: { accountId: "test", displayName: "Test", grantedScopes: [] },
  metadata: {},
};

beforeEach(() => setDefaultGuardedFetchDnsLookup(null));

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
});

async function run(actionName: string, input: Record<string, unknown>, responses: unknown[]) {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()));
  vi.stubGlobal("fetch", fetcher);
  const context: ExecutionContext = { getCredential: async () => credential };
  const result = await executeAction(
    provider.actions.find((action) => action.name === actionName)!,
    executors[`googlecalendar.${actionName}`],
    input,
    context,
  );
  expect(result).toMatchObject({ ok: true });
  const [url, init] = fetcher.mock.calls.at(-1)!;
  return { url: new URL(String(url)), method: init?.method, body: JSON.parse(String(init?.body)) };
}

describe("Google Calendar list colors", () => {
  const colors = { backgroundColor: "#0088aa", foregroundColor: "#ffffff" };

  it("asks Google to write RGB colors when patching them", async () => {
    const { url, method, body } = await run("patch_calendar_list_entry", { calendarId: "primary", entry: colors }, [
      {},
    ]);
    expect(method).toBe("PATCH");
    expect(url.searchParams.get("colorRgbFormat")).toBe("true");
    expect(body).toEqual(colors);
  });

  it("asks Google to write RGB colors when a full update changes one", async () => {
    const { url, method, body } = await run(
      "update_calendar_list_entry",
      { calendarId: "primary", entry: { backgroundColor: "#112233" } },
      [{ id: "primary", ...colors }, {}],
    );
    expect(method).toBe("PUT");
    expect(url.searchParams.get("colorRgbFormat")).toBe("true");
    expect(body).toEqual({ ...colors, backgroundColor: "#112233" });
  });

  it("leaves the query alone when a full update changes something other than a color", async () => {
    const { url } = await run(
      "update_calendar_list_entry",
      { calendarId: "primary", entry: { summaryOverride: "Work" } },
      [{ id: "primary", ...colors }, {}],
    );
    expect(url.searchParams.has("colorRgbFormat")).toBe(false);
  });

  it("leaves the query alone when no color is written", async () => {
    const { url } = await run("patch_calendar_list_entry", { calendarId: "primary", entry: { hidden: true } }, [{}]);
    expect(url.searchParams.has("colorRgbFormat")).toBe(false);
  });
});
