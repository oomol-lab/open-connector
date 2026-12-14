import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "deepseek", displayName: "DeepSeek API Key", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };

describe("DeepSeek inference timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setDefaultGuardedFetchDnsLookup(null);
  });

  it.each(["create_chat_completion", "create_anthropic_message"])(
    "%s waits for a response that takes longer than 30 seconds",
    async (action) => {
      vi.useFakeTimers();
      setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
      vi.stubGlobal(
        "fetch",
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(Response.json({ id: "response-1" })), 60_000);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      );

      const result = expect(
        executors[`deepseek.${action}`]!({ model: "test-model", messages: [{ role: "user", content: "hi" }] }, context),
      ).resolves.toMatchObject({ ok: true, output: { id: "response-1" } });

      await vi.advanceTimersByTimeAsync(60_000);
      await result;
    },
  );
});
