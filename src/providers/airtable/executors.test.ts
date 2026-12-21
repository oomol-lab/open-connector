import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { ProviderRequestError } from "../provider-runtime.ts";
import { credentialValidators, executors } from "./executors.ts";

const oauthCredential: ResolvedCredential = {
  authType: "oauth2",
  accessToken: "airtable-oauth-token",
  tokenType: "Bearer",
  profile: { accountId: "usr123", displayName: "Airtable User", grantedScopes: [] },
  metadata: {},
};

function createContext(signal?: AbortSignal): ExecutionContext {
  return {
    signal,
    getCredential: async () => oauthCredential,
  } as unknown as ExecutionContext;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("Airtable credentials", () => {
  it("validates OAuth credentials and records the granted scopes", async () => {
    const result = await credentialValidators.oauth2!(
      {
        authType: "oauth2",
        accessToken: "airtable-oauth-token",
        tokenType: "Bearer",
        profile: { accountId: "oauth2", displayName: "OAuth Credential", grantedScopes: [] },
        metadata: {},
      },
      {
        fetcher: async (url, init) => {
          expect(new URL(url.toString()).pathname).toBe("/v0/meta/whoami");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer airtable-oauth-token");
          return Response.json({
            id: "usr123",
            scopes: ["data.records:read", "schema.bases:read"],
          });
        },
      },
    );

    expect(result).toMatchObject({
      profile: { accountId: "usr123", displayName: "usr123" },
      grantedScopes: ["data.records:read", "schema.bases:read"],
      metadata: {
        validationEndpoint: "/v0/meta/whoami",
        currentUser: { id: "usr123" },
      },
    });
  });

  it("keeps personal access token validation compatible with the same identity endpoint", async () => {
    const result = await credentialValidators.apiKey!(
      { apiKey: "airtable-pat", values: {} },
      {
        fetcher: async (url, init) => {
          expect(new URL(url.toString()).pathname).toBe("/v0/meta/whoami");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer airtable-pat");
          return Response.json({ id: "usr456" });
        },
      },
    );

    expect(result).toMatchObject({
      profile: { accountId: "usr456", displayName: "usr456" },
      grantedScopes: [],
    });
  });

  it("forwards abort signal in apiKey and oauth2 credential validators", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | null | undefined> = [];

    const fetcher: typeof fetch = async (_url, init) => {
      seenSignals.push(init?.signal);
      return Response.json({ id: "usr789" });
    };

    await credentialValidators.apiKey!({ apiKey: "airtable-pat", values: {} }, { fetcher, signal: controller.signal });
    await credentialValidators.oauth2!(
      {
        authType: "oauth2",
        accessToken: "airtable-oauth-token",
        tokenType: "Bearer",
        profile: { accountId: "oauth2", displayName: "OAuth Credential", grantedScopes: [] },
        metadata: {},
      },
      { fetcher, signal: controller.signal },
    );

    expect(seenSignals).toEqual([controller.signal, controller.signal]);
  });

  it("maps aborted credential validation requests to 504", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("The operation was aborted.", "AbortError"));

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "airtable-pat", values: {} },
        {
          signal: controller.signal,
          fetcher: async () => {
            throw new DOMException("The operation was aborted.", "AbortError");
          },
        },
      ),
    ).rejects.toMatchObject({
      status: 504,
    } satisfies Partial<ProviderRequestError>);
  });
});

describe("Airtable action executors", () => {
  it("forwards abort signal across action requests", async () => {
    const controller = new AbortController();
    const seenSignals: Array<AbortSignal | null | undefined> = [];

    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      seenSignals.push(init?.signal);
      return Response.json({ bases: [], records: [] });
    });
    vi.stubGlobal("fetch", fetcher);

    const listBasesResult = await executors["airtable.list_bases"]!({}, createContext(controller.signal));
    const listRecordsResult = await executors["airtable.list_records"]!(
      { baseId: "app123", tableIdOrName: "tbl123" },
      createContext(controller.signal),
    );

    expect(listBasesResult).toMatchObject({ ok: true });
    expect(listRecordsResult).toMatchObject({ ok: true });
    expect(seenSignals).toHaveLength(2);
    for (const signal of seenSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
    }
    controller.abort();
    for (const signal of seenSignals) {
      expect(signal?.aborted).toBe(true);
    }
  });

  it("maps aborted action requests and response parsing to 504", async () => {
    const controller = new AbortController();
    const abortError = new DOMException("The operation was aborted.", "AbortError");

    const requestAbortFetcher = vi.fn(async () => {
      throw abortError;
    });
    vi.stubGlobal("fetch", requestAbortFetcher);

    const requestResult = await executors["airtable.list_bases"]!({}, createContext(controller.signal));
    expect(requestResult).toMatchObject({
      ok: false,
      error: {
        details: {
          status: 504,
        },
      },
    });

    const parseAbortFetcher = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => {
            throw abortError;
          },
        }) as unknown as Response,
    );
    vi.stubGlobal("fetch", parseAbortFetcher);

    const parseResult = await executors["airtable.list_bases"]!({}, createContext(controller.signal));
    expect(parseResult).toMatchObject({
      ok: false,
      error: {
        details: {
          status: 504,
        },
      },
    });
  });
});
