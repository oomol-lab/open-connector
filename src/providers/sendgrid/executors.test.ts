import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "SG.test_key_123",
  values: { apiKey: "SG.test_key_123" },
  metadata: {},
  profile: { accountId: "api_key", displayName: "SendGrid API Key", grantedScopes: [] },
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => apiKeyCredential,
  } as unknown as ExecutionContext;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("sendgrid provider executors", () => {
  it("preserves non-JSON error response bodies instead of failing on a consumed stream", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("502 Bad Gateway from upstream proxy", {
          status: 502,
          headers: { "content-type": "text/plain" },
        }),
    );
    vi.stubGlobal("fetch", fetcher);

    const result = await executors["sendgrid.get_account_info"]!({}, createContext());

    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "502 Bad Gateway from upstream proxy",
      },
    });
  });

  it("extracts structured JSON error messages and falls back on empty bodies", async () => {
    const jsonFetcher = vi.fn(
      async () =>
        new Response(JSON.stringify({ errors: [{ message: "The provided authorization grant is invalid" }] }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", jsonFetcher);

    const jsonResult = await executors["sendgrid.get_account_info"]!({}, createContext());
    expect(jsonResult).toMatchObject({
      ok: false,
      error: {
        message: "The provided authorization grant is invalid",
      },
    });

    const emptyFetcher = vi.fn(async () => new Response("", { status: 500 }));
    vi.stubGlobal("fetch", emptyFetcher);

    const emptyResult = await executors["sendgrid.get_account_info"]!({}, createContext());
    expect(emptyResult).toMatchObject({
      ok: false,
      error: {
        message: "SendGrid request failed with status 500",
      },
    });
  });

  it("forwards abort signal across sendgrid action executors", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | null | undefined> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seenSignals.push(init?.signal);
      const urlString = String(url);
      if (urlString.includes("/v3/mail/send")) {
        return new Response(null, { status: 202, headers: { "x-message-id": "msg_123" } });
      }
      return new Response(JSON.stringify({ type: "free", reputation: 99, scopes: ["mail.send"], result: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);

    const context = createContext(controller.signal);

    await executors["sendgrid.get_account_info"]!({}, context);
    await executors["sendgrid.get_user_scopes"]!({}, context);
    await executors["sendgrid.list_transactional_templates"]!({}, context);
    await executors["sendgrid.send_email"]!(
      {
        from: { email: "sender@example.com" },
        to: [{ email: "recipient@example.com" }],
        subject: "Hello",
        textContent: "Hi",
      },
      context,
    );

    expect(seenSignals).toHaveLength(4);
    for (const signal of seenSignals) {
      expect(signal).toBe(controller.signal);
    }
  });

  it("forwards abort signal in apiKey credential validator", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      const urlString = String(url);
      if (urlString.includes("/v3/scopes")) {
        return new Response(JSON.stringify({ scopes: ["mail.send"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ email: "ops@example.com" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const result = await credentialValidators.apiKey!(
      { apiKey: "SG.test_key_123", values: {} },
      { fetcher: fetcher as unknown as typeof fetch, signal: controller.signal },
    );

    expect(result).toMatchObject({ profile: { accountId: "ops@example.com" } });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
    expect(fetcher.mock.calls[1]?.[1]?.signal).toBe(controller.signal);
  });

  it("maps aborted requests to 504 timeouts instead of 502 errors", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("The operation was aborted.", "AbortError"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.signal?.aborted) {
          throw init.signal.reason;
        }
        return new Response("{}", { status: 200 });
      }),
    );

    const result = await executors["sendgrid.get_account_info"]!({}, createContext(controller.signal));
    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "SendGrid request timed out",
      },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "SG.test_key_123", values: {} },
        {
          fetcher: (async (_url: string | URL | Request, init?: RequestInit) => {
            if (init?.signal?.aborted) {
              throw init.signal.reason;
            }
            return new Response("{}", { status: 200 });
          }) as unknown as typeof fetch,
          signal: controller.signal,
        },
      ),
    ).rejects.toMatchObject({ status: 504, message: "SendGrid request timed out" });
  });

  it("falls back to status message for non-object JSON error payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("null", { status: 500, headers: { "content-type": "application/json" } })),
    );

    const result = await executors["sendgrid.get_account_info"]!({}, createContext());
    expect(result).toMatchObject({
      ok: false,
      error: {
        message: "SendGrid request failed with status 500",
      },
    });
  });
});
