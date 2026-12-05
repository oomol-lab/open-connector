import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "mv_test_key",
  values: {},
  profile: { accountId: "mailveri:test", displayName: "MailVeri test", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = { getCredential: async () => credential };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MailVeri verify_email", () => {
  it("posts the address as a form field named mail", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      expect(request.url).toBe("https://api.mailveri.com/v1/verify-mail/");
      expect(request.method).toBe("POST");
      expect(request.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
      expect(request.headers.get("authorization")).toBe("Bearer mv_test_key");
      expect(await request.text()).toBe("mail=alice%40example.com");
      return Response.json({
        error: 0,
        status: "VALID",
        mail: "alice@example.com",
        message: "Deliverable",
        quality_score: 98,
        is_forwarding: false,
        credits_used: 1,
        balance: 42,
      });
    });
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["mailveri.verify_email"]!({ email: "alice@example.com" }, context);

    expect(result).toEqual({
      ok: true,
      output: {
        status: "VALID",
        email: "alice@example.com",
        message: "Deliverable",
        quality_score: 98,
        is_forwarding: false,
        credits_used: 1,
        balance: 42,
      },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
