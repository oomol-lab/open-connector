import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-rizamo-key",
  values: { apiKey: "test-rizamo-key" },
  profile: { accountId: "api_key", displayName: "Rizamo API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = { getCredential: async () => credential };

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(respond: () => Response): Request[] {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    return respond();
  });
  return calls;
}

function rizamoError(status: number, code: string, message: string, headers?: Record<string, string>): Response {
  return Response.json({ error: { code, message }, requestId: "req_1" }, { status, headers });
}

describe("rizamo executors", () => {
  it("sends the idempotency key as a header and the rest as the post", async () => {
    const calls = stubFetch(() => Response.json({ id: "post_1", status: "draft" }, { status: 201 }));
    const post = { profileId: "prof_1", targets: [{ accountId: "acc_1" }], text: "Hello" };

    const result = await executors["rizamo.create_post"]!({ ...post, idempotencyKey: "key-1" }, context);

    expect(result).toEqual({ ok: true, output: { id: "post_1", status: "draft" } });
    expect(`${calls[0]!.method} ${calls[0]!.url}`).toBe("POST https://api.rizamo.com/v1/posts");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-rizamo-key");
    expect(calls[0]!.headers.get("idempotency-key")).toBe("key-1");
    expect(await calls[0]!.json()).toEqual(post);
  });

  it("keeps a null scheduledAt, which clears a draft's time, and leaves the ID out of the body", async () => {
    const calls = stubFetch(() => Response.json({ id: "post_1" }));

    await executors["rizamo.update_post"]!({ postId: "post_1", scheduledAt: null }, context);

    expect(`${calls[0]!.method} ${calls[0]!.url}`).toBe("PATCH https://api.rizamo.com/v1/posts/post_1");
    expect(await calls[0]!.json()).toEqual({ scheduledAt: null });
  });

  it("does not report a missing scope as a rejected key", async () => {
    stubFetch(() => rizamoError(403, "forbidden", "This key needs the posts:read scope."));

    const result = await executors["rizamo.get_post"]!({ postId: "post_1" }, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "This key needs the posts:read scope. (forbidden)" },
    });
  });

  it("reports how long to wait after a rate limit", async () => {
    stubFetch(() => rizamoError(429, "rate_limited", "Too many calls.", { "retry-after": "60" }));

    const result = await executors["rizamo.list_posts"]!({}, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { status: 429, details: { retryAfterSeconds: 60 } } },
    });
  });

  it("rejects a bad key when connecting", async () => {
    const calls = stubFetch(() => rizamoError(401, "unauthorized", "This API key is not valid."));

    await expect(
      credentialValidators.apiKey!({ apiKey: "bad", values: { apiKey: "bad" } }, { fetcher: fetch }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });
    expect(calls[0]!.url).toBe("https://api.rizamo.com/v1/profiles");
  });
});
