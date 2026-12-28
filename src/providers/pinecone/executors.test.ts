import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const context: ExecutionContext = {
  getCredential: async () => ({
    authType: "api_key",
    apiKey: "pinecone-test-key",
    values: {},
    profile: { accountId: "test", displayName: "Pinecone", grantedScopes: [] },
    metadata: {},
  }),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Pinecone index hosts", () => {
  it.each([
    "https://vectors.svc.example.net",
    "https://vectors.svc.pinecone.io.example.net",
    "https://vectors.svc.pinecone.io:8443",
  ])("does not send the API key to %s", async (indexHost) => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["pinecone.query_vectors"]!({ indexHost, id: "x", topK: 1 }, context);
    expect(fetcher).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { details: { status: 400 } } });
  });

  it("sends the API key to a Pinecone index host", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ matches: [] }));
    vi.stubGlobal("fetch", fetcher);

    const indexHost = "https://index-abc123.svc.us-east-1-aws.PINECONE.IO/";
    const result = await executors["pinecone.query_vectors"]!({ indexHost, id: "x", topK: 1 }, context);
    expect(result.ok).toBe(true);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://index-abc123.svc.us-east-1-aws.pinecone.io/query");
    expect(new Headers(init?.headers).get("Api-Key")).toBe("pinecone-test-key");
  });
});
