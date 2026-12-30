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
    executors[`googledocs.${actionName}`],
    input,
    context,
  );
  expect(result).toMatchObject({ ok: true });
  const [url, init] = fetcher.mock.calls.at(-1)!;
  return {
    url: new URL(String(url)),
    method: init?.method,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  };
}

describe("Google Docs delete_paragraph_bullets", () => {
  const range = { startIndex: 1, endIndex: 20 };

  it("puts the tab on the range", async () => {
    const { body } = await run("delete_paragraph_bullets", { document_id: "doc-1", range, tab_id: "t.1" }, [
      { documentId: "doc-1", replies: [{}] },
    ]);
    expect(body.requests).toEqual([{ deleteParagraphBullets: { range: { ...range, tabId: "t.1" } } }]);
  });

  it("keeps a tab already named by the range", async () => {
    const { body } = await run(
      "delete_paragraph_bullets",
      { document_id: "doc-1", range: { ...range, tabId: "t.2" }, tab_id: "t.1" },
      [{ documentId: "doc-1", replies: [{}] }],
    );
    expect(body.requests).toEqual([{ deleteParagraphBullets: { range: { ...range, tabId: "t.2" } } }]);
  });
});

describe("Google Docs search_documents", () => {
  it("groups the native Drive expression under the document filters", async () => {
    const query = "'labels/contract' in labels or name contains 'Q2'";
    const { url } = await run("search_documents", { query }, [{ files: [] }]);
    expect(url.searchParams.get("q")).toBe(
      `mimeType='application/vnd.google-apps.document' and trashed=false and (${query})`,
    );
  });
});
