import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const context: ExecutionContext = { getCredential: async () => ({ authType: "no_auth" }) };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Crossref", () => {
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
