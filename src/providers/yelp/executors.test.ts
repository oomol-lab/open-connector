import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential = {
  authType: "api_key" as const,
  apiKey: "yelp-api-key",
  values: {},
  profile: { accountId: "yelp-api-key", displayName: "Yelp API Key", grantedScopes: [] },
  metadata: {},
};

function context(signal?: AbortSignal): ExecutionContext {
  return { getCredential: async () => apiKeyCredential, signal };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Yelp requests", () => {
  it("validates an API key via businesses search", async () => {
    const result = await credentialValidators.apiKey!(apiKeyCredential, {
      fetcher: async (url, init) => {
        expect(url.toString()).toBe("https://api.yelp.com/v3/businesses/search?location=San+Francisco%2C+CA&limit=1");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer yelp-api-key");
        return Response.json({ businesses: [{ id: "biz-1" }] });
      },
    });

    expect(result).toMatchObject({
      profile: { accountId: "yelp-api-key", displayName: "Yelp API Key" },
      metadata: { resultCount: 1 },
    });
  });

  it("keeps the upstream status when a JSON-typed error response has a non-JSON body", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>bad gateway</html>", {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["yelp.search_businesses"]({ location: "NYC" }, context())).resolves.toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "<html>bad gateway</html>",
        details: {
          status: 429,
          details: "<html>bad gateway</html>",
        },
      },
    });
  });

  it("maps 401 with a malformed JSON body to 400 during credential validation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("Unauthorized", {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(credentialValidators.apiKey!(apiKeyCredential, { fetcher })).rejects.toMatchObject({
      status: 400,
      message: "Unauthorized",
      details: "Unauthorized",
    });
  });

  it.each([429, 503])("preserves Retry-After in error details for %i responses", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { description: "Too many requests" } }), {
        status,
        headers: { "content-type": "application/json", "retry-after": "45" },
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["yelp.search_businesses"]({ location: "NYC" }, context())).resolves.toMatchObject({
      ok: false,
      error: {
        message: "Too many requests",
        details: {
          status,
          details: {
            error: { description: "Too many requests" },
            retryAfterSeconds: 45,
          },
        },
      },
    });
  });

  it("reports a non-JSON success response as 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html>ok</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );

    await expect(credentialValidators.apiKey!(apiKeyCredential, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "Yelp returned invalid JSON",
    });
  });

  it.each([200, 500])("reports 504 when the caller aborts while a %i body is read", async (status) => {
    const controller = new AbortController();
    const body = new ReadableStream({
      pull(stream) {
        controller.abort();
        stream.error(controller.signal.reason);
      },
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));

    await expect(
      credentialValidators.apiKey!(apiKeyCredential, { fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({ status: 504, message: "Yelp request timed out" });
  });

  it("times out a stalled action request", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
          }),
      ),
    );

    const onResult = vi.fn();
    void executors["yelp.search_businesses"]({ location: "NYC" }, context()).then(onResult);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(onResult).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({
          message: "Yelp request timed out",
          details: expect.objectContaining({ status: 504 }),
        }),
      }),
    );
  });

  it("rejects dot segments in businessId without calling fetch", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["yelp.get_business_details"]({ businessId: ".." }, context())).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
