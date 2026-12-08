import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors, proxy } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "st_live_test",
  values: {},
  profile: { accountId: "acct_1", displayName: "SocialTap", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const meta = {
  request_id: "req_1",
  platform: "tiktok",
  source: "api",
  is_cached: false,
  credits_charged: 1,
  credits_remaining: 99,
};

function errorResponse(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message, status, retryable: false } }, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SocialTap", () => {
  it("validates the API key with the account route and reports a rejected key as a field error", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://socialtap.dev/v1/account");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("st_live_test");
      return Response.json({
        data: { id: "acct_1", email: "dev@example.com", plan: "free", balance: 5, available: 5 },
      });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "st_live_test", values: {} }, { fetcher })).resolves.toEqual({
      profile: { accountId: "acct_1", displayName: "dev@example.com" },
      metadata: { apiBaseUrl: "https://socialtap.dev", validationEndpoint: "/v1/account", balance: 5 },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad", values: {} },
        { fetcher: async () => errorResponse(401, "unauthorized", "Unknown API key.") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Unknown API key." });
  });

  it("reads a page of a list endpoint into items, paging and request details", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      const requested = new URL(url.toString());
      expect(requested.pathname).toBe("/v1/tiktok/comments");
      expect(Object.fromEntries(requested.searchParams)).toEqual({
        url: "https://www.tiktok.com/@scout2015/video/6718335390845095173",
        limit: "20",
        cursor: "c1.next",
      });
      return Response.json({
        data: [{ platform: "tiktok", id: "1", post_id: "6718335390845095173", text: "hi" }],
        page: { has_more: false, next_cursor: null, next_cursor_expires_at: null, end_reason: "end" },
        meta,
      });
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["socialtap.list_comments"]!(
        {
          platform: "tiktok",
          url: "https://www.tiktok.com/@scout2015/video/6718335390845095173",
          limit: 20,
          cursor: "c1.next",
        },
        context,
      ),
    ).resolves.toEqual({
      ok: true,
      output: {
        comments: [{ platform: "tiktok", id: "1", post_id: "6718335390845095173", text: "hi" }],
        page: { hasMore: false, nextCursor: null, endReason: "end" },
        meta: {
          requestId: "req_1",
          platform: "tiktok",
          source: "api",
          cached: false,
          creditsCharged: 1,
          creditsRemaining: 99,
          warnings: [],
        },
      },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("calls any endpoint by ID with its parameters and refuses an ID that is not one", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      const requested = new URL(url.toString());
      expect(requested.pathname).toBe("/v1/instagram/reels");
      expect(requested.searchParams.get("handle")).toBe("nasa");
      expect(requested.searchParams.get("max_age")).toBe("3600");
      return Response.json({ data: [], page: { has_more: true, next_cursor: "c1.x", end_reason: null }, meta });
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["socialtap.call_endpoint"]!(
        { endpoint: "instagram.reels", params: { handle: "nasa", max_age: 3600 } },
        context,
      ),
    ).resolves.toMatchObject({ ok: true, output: { data: [], page: { hasMore: true, nextCursor: "c1.x" } } });
    await expect(
      executors["socialtap.call_endpoint"]!({ endpoint: "../account", params: {} }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each([
    [429, "rate_limited", "rate_limited"],
    [503, "overloaded", "provider_error"],
  ])("preserves retry timing and upstream details for HTTP %i", async (status, upstreamCode, code) => {
    const payload = { error: { code: upstreamCode, message: "Try again later.", details: { retry_after: 12 } } };
    vi.stubGlobal("fetch", async () => Response.json(payload, { status, headers: { "Retry-After": "12" } }));

    await expect(
      executors["socialtap.get_profile"]!({ platform: "instagram", handle: "nasa" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code,
        message: "Try again later.",
        details: { status: status >= 500 ? 502 : status, details: { ...payload, retryAfterSeconds: 12 } },
      },
    });
  });

  it("keeps credential failures apart from items that are not public and from an empty balance", async () => {
    const cases: Array<[Response, string]> = [
      [errorResponse(401, "unauthorized", "Unknown API key."), "authorization_failed"],
      [Response.json({}, { status: 401 }), "provider_error"],
      [
        Response.json({ error: { code: "forbidden", details: { reason: "suspended" } } }, { status: 403 }),
        "provider_error",
      ],
      [
        Response.json({ error: { code: "forbidden", details: { reason: "key_expired" } } }, { status: 403 }),
        "authorization_failed",
      ],
      [errorResponse(403, "private_or_unavailable", "The account is private."), "invalid_input"],
      [errorResponse(402, "insufficient_credits", "Not enough credits."), "insufficient_credit"],
      [errorResponse(503, "upstream_blocked", "The platform refused every attempt."), "provider_error"],
    ];
    for (const [response, code] of cases) {
      vi.stubGlobal("fetch", async () => response);
      await expect(
        executors["socialtap.get_profile"]!({ platform: "instagram", handle: "nasa" }, context),
      ).resolves.toMatchObject({ ok: false, error: { code } });
    }
  });
});

it.each([
  [404, "no_transcript", undefined, "invalid_input"],
  [451, "unavailable_for_legal_reasons", undefined, "invalid_input"],
  [403, "forbidden", "suspended", "provider_error"],
  [403, "forbidden", "key_expired", "authorization_failed"],
  [401, undefined, undefined, "provider_error"],
])("preserves HTTP %i classification through actions and proxy", async (status, upstreamCode, reason, code) => {
  vi.stubGlobal("fetch", async () => Response.json({ error: { code: upstreamCode, details: { reason } } }, { status }));
  const expected = { ok: false, error: { code, details: { status } } };
  expect(
    await executors["socialtap.get_transcript"]!(
      { platform: "youtube", url: "https://youtube.com/watch?v=example" },
      context,
    ),
  ).toMatchObject(expected);
  expect(await proxy({ method: "GET", endpoint: "/v1/youtube/transcript" }, context)).toMatchObject(expected);
});
it("preserves partial-data warnings and defaults missing warnings to an empty array", async () => {
  const warnings = [
    {
      code: "partial_data",
      message: "Retry later",
      doc_url: "https://socialtap.dev/docs/requests/",
      fields: ["profile.followers"],
      extra: true,
    },
  ];
  for (const value of [warnings, undefined]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ data: {}, meta: { warnings: value } })),
    );
    await expect(
      executors["socialtap.get_profile"]!({ platform: "instagram", handle: "nasa" }, context),
    ).resolves.toMatchObject({ ok: true, output: { meta: { warnings: value ?? [] } } });
    await expect(
      executors["socialtap.call_endpoint"]!({ endpoint: "instagram.profile", params: { handle: "nasa" } }, context),
    ).resolves.toMatchObject({ ok: true, output: { meta: { warnings: value ?? [] } } });
  }
});
