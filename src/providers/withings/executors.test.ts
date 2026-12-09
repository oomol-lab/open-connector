import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { proxy } from "./executors.ts";

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(null);
  vi.unstubAllGlobals();
});

describe("Withings proxy requests", () => {
  it("rewrites the RPC action and parameters into the form body Withings expects", async () => {
    const calls: Array<{ url: string; body: string; contentType: string | null; authorization: string | null }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: input.toString(),
        body: String(init?.body),
        contentType: headers.get("content-type"),
        authorization: headers.get("authorization"),
      });
      return Response.json({ status: 0, body: { measuregrps: [] } });
    });

    const result = await proxy(
      { endpoint: "/measure", method: "POST", query: { action: "getmeas", meastypes: "1,6" } },
      executionContext(),
    );

    // The action and its parameters must leave the URL: Withings reads them from the form body only.
    expect(calls).toEqual([
      {
        url: "https://wbsapi.withings.net/measure",
        body: "action=getmeas&meastypes=1%2C6",
        contentType: "application/x-www-form-urlencoded",
        authorization: "Bearer withings-token",
      },
    ]);
    expect(result).toMatchObject({ ok: true, response: { status: 200 } });
  });

  it("merges a JSON body into the form fields", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return Response.json({ status: 0, body: {} });
    });

    await proxy(
      {
        endpoint: "/v2/measure",
        method: "POST",
        query: { action: "getactivity" },
        body: { startdateymd: "2026-08-01" },
      },
      executionContext(),
    );

    expect(bodies).toEqual(["action=getactivity&startdateymd=2026-08-01"]);
  });

  it("keeps a GET request's fields in the query string, because fetch rejects a GET body", async () => {
    const calls: Array<{ url: string; body: string | null }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      // Real fetch builds a Request, which throws when GET/HEAD carries a body.
      new Request(input, init);
      calls.push({ url: input.toString(), body: init?.body === undefined ? null : String(init.body) });
      return Response.json({ status: 0, body: {} });
    });

    const result = await proxy(
      { endpoint: "/measure", method: "GET", query: { action: "getmeas", meastypes: "1" } },
      executionContext(),
    );

    expect(calls).toEqual([{ url: "https://wbsapi.withings.net/measure?action=getmeas&meastypes=1", body: null }]);
    expect(result).toMatchObject({ ok: true, response: { status: 200 } });
  });

  it("keeps a caller's form-encoded string body instead of dropping it", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return Response.json({ status: 0, body: {} });
    });

    await proxy({ endpoint: "/measure", method: "POST", body: "action=getmeas&category=1" }, executionContext());

    expect(bodies).toEqual(["action=getmeas&category=1"]);
  });

  it("rejects a body that is neither an object nor a form string", async () => {
    const result = await proxy({ endpoint: "/measure", method: "POST", body: 42 }, executionContext());

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("passes the legacy /user webservice through", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: input.toString(), body: String(init?.body) });
      return Response.json({ status: 0, body: { user: { id: 1 } } });
    });

    // get_user_info and the credential validator both use /user?action=getinfo.
    const result = await proxy({ endpoint: "/user", method: "POST", query: { action: "getinfo" } }, executionContext());

    expect(calls).toEqual([{ url: "https://wbsapi.withings.net/user", body: "action=getinfo" }]);
    expect(result).toMatchObject({ ok: true, response: { status: 200 } });
  });

  it("fails when a 200 response carries a non-zero envelope status", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ status: 401, body: {}, error: "invalid_token" }));

    // Withings reports a bad token inside a 200 response; a proxy caller must not
    // see ok:true for it, matching what the actions return.
    const result = await proxy(
      { endpoint: "/measure", method: "POST", query: { action: "getmeas" } },
      executionContext(),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Withings request failed (status 401): invalid_token" },
    });
  });

  it("fails with rate_limited when a 200 response carries Withings' throttle status", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ status: 601, body: {}, error: "Too Many Requests" }));

    const result = await proxy(
      { endpoint: "/measure", method: "POST", query: { action: "getmeas" } },
      executionContext(),
    );

    expect(result).toMatchObject({ ok: false, error: { code: "rate_limited", details: { status: 429 } } });
  });

  it("does not follow a redirect, so the form body is never resent to another origin", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      calls.push(input.toString());
      return new Response(null, { status: 302, headers: { location: "https://elsewhere.example/measure" } });
    });

    const result = await proxy(
      { endpoint: "/measure", method: "POST", query: { action: "getmeas" } },
      executionContext(),
    );

    // `redirect: "manual"` keeps the 3xx here instead of re-posting the body.
    expect(calls).toEqual(["https://wbsapi.withings.net/measure"]);
    expect(result).toMatchObject({ ok: false, error: { details: { status: 302 } } });
  });

  it("does not try to read an envelope from a HEAD response", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 200 }));

    // A HEAD response has no body, so there is no status to inspect.
    const result = await proxy(
      { endpoint: "/measure", method: "HEAD", query: { action: "getmeas" } },
      executionContext(),
    );

    expect(result).toMatchObject({ ok: true, response: { status: 200, data: null } });
  });

  it("releases the response body when the envelope clone cannot be read", async () => {
    const cancel = vi.fn(async () => undefined);
    // A substituted response: the proxy never receives it, so only the transport
    // can release its body.
    const response = {
      ok: true,
      status: 200,
      body: { cancel },
      clone: () => new Response("not json", { status: 200 }),
    } as unknown as Response;
    vi.stubGlobal("fetch", async () => response);

    const result = await proxy(
      { endpoint: "/measure", method: "POST", query: { action: "getmeas" } },
      executionContext(),
    );

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
    expect(cancel).toHaveBeenCalled();
  });

  it("releases the body of a failed HTTP response and keeps Retry-After", async () => {
    let cancelled = false;
    const tracked = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("Too Many Requests"));
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal("fetch", async () => new Response(tracked, { status: 429, headers: { "retry-after": "7" } }));

    const result = await proxy(
      { endpoint: "/measure", method: "POST", query: { action: "getmeas" } },
      executionContext(),
    );

    // The shared runtime nests a provider error's details under `details`.
    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { status: 429, details: { retryAfterSeconds: 7 } } },
    });
    expect(cancelled).toBe(true);
  });

  it("rejects a path that is not a Withings webservice", async () => {
    const result = await proxy({ endpoint: "/v1/thing", method: "POST" }, executionContext());

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

function executionContext(): ExecutionContext {
  return {
    getCredential: async (): Promise<ResolvedCredential> => ({
      authType: "oauth2",
      accessToken: "withings-token",
      tokenType: "Bearer",
      refreshToken: "withings-refresh",
      profile: { accountId: "3537173", displayName: "Hibiki", grantedScopes: ["user.metrics"] },
      metadata: {},
    }),
  };
}
