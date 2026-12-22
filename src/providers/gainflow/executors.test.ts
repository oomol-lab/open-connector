import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { validateActionInput } from "../../core/validation.ts";
import { gainflowActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "acc_1", displayName: "Gainflow API Key", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const monitorId = "01a29878-2553-7e0c-a94a-b114edba66e2";
const pageUrl = "https://gainflow.ai/pricing";

interface SentRequest {
  url: string;
  method: string;
  authorization: string | null;
  body: unknown;
}

function stubFetch(respond: () => Response): SentRequest[] {
  const requests: SentRequest[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: url.toString(),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return respond();
  });
  return requests;
}

function problem(status: number, fields: Record<string, unknown>, headers?: Record<string, string>): Response {
  return Response.json({ status, ...fields }, { status, headers });
}

function isValidInput(name: string, input: Record<string, unknown>): boolean {
  return validateActionInput(
    gainflowActions.find((action) => action.name === name)!,
    input,
  ).valid;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("gainflow", () => {
  it.each([
    ["scrape_url", { url: pageUrl }, "POST", "/scrape", { url: pageUrl }],
    ["lookup_brand", { domain: "gainflow.ai" }, "POST", "/brands/lookup", { domain: "gainflow.ai" }],
    ["preview_monitor", { url: pageUrl }, "POST", "/monitors", { url: pageUrl, dry_run: true }],
    ["create_monitor", { url: pageUrl }, "POST", "/monitors", { url: pageUrl }],
    ["list_monitors", { limit: 2, cursor: "next" }, "GET", "/monitors?limit=2&cursor=next", undefined],
    [
      "update_monitor",
      { monitor_id: monitorId, status: "paused" },
      "PATCH",
      `/monitors/${monitorId}`,
      { status: "paused" },
    ],
    ["delete_monitor", { monitor_id: monitorId }, "DELETE", `/monitors/${monitorId}`, undefined],
    ["run_monitor", { monitor_id: monitorId }, "POST", `/monitors/${monitorId}/run`, undefined],
    ["list_monitor_events", { monitor_id: monitorId }, "GET", `/monitors/${monitorId}/events`, undefined],
  ])("sends %s to the documented endpoint", async (name, input, method, path, body) => {
    const requests = stubFetch(() => Response.json({ id: "result" }));

    await expect(executors[`gainflow.${name}`]!(input, context)).resolves.toEqual({
      ok: true,
      output: { id: "result" },
    });
    expect(requests).toEqual([
      { url: `https://api.gainflow.ai/v1${path}`, method, authorization: "Bearer test-key", body },
    ]);
  });

  it("reads the account from the balance request when a key is connected", async () => {
    const fetcher = vi.fn(async () => Response.json({ account_id: "acc_1", available_credits: 10 }));

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      profile: { accountId: "acc_1", displayName: "Gainflow API Key" },
      metadata: {},
    });
  });

  it("reports a rejected key as a field error while connecting and as a reconnect afterwards", async () => {
    const rejected = () =>
      problem(401, { title: "Unauthorized", detail: "Provide a valid key.", code: "UNAUTHORIZED" });

    await expect(
      credentialValidators.apiKey!({ apiKey: "bad", values: {} }, { fetcher: async () => rejected() }),
    ).rejects.toMatchObject({ status: 400, message: "Provide a valid key." });

    stubFetch(rejected);
    await expect(executors["gainflow.scrape_url"]!({ url: pageUrl }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Provide a valid key." },
    });
  });

  it("keeps the reason, the credit code and the retry delay of failed requests", async () => {
    stubFetch(() => problem(402, { title: "Insufficient credits", code: "INSUFFICIENT_CREDITS" }));
    await expect(executors["gainflow.scrape_url"]!({ url: pageUrl }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "insufficient_credit", message: "Insufficient credits" },
    });

    stubFetch(() => problem(429, { title: "Too many requests" }, { "retry-after": "7" }));
    await expect(executors["gainflow.scrape_url"]!({ url: pageUrl }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 7 } } },
    });
  });

  it("keeps a missing monitor as a 404", async () => {
    stubFetch(() => problem(404, { title: "Monitor not found", code: "NOT_FOUND" }));

    await expect(executors["gainflow.get_monitor"]!({ monitor_id: monitorId }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "Monitor not found", details: { status: 404 } },
    });
  });

  it("needs exactly one way to identify a brand and at least one monitor change", () => {
    expect(isValidInput("lookup_brand", { domain: "gainflow.ai", include: ["kyb"] })).toBe(true);
    expect(isValidInput("lookup_brand", {})).toBe(false);
    expect(isValidInput("lookup_brand", { domain: "gainflow.ai", url: pageUrl })).toBe(false);
    expect(isValidInput("update_monitor", { monitor_id: monitorId })).toBe(false);
  });

  it("lets a monitor update clear the fields the API can clear", async () => {
    const cleared = { name: null, prompt: null, threshold: null, webhook_id: null };
    expect(isValidInput("update_monitor", { monitor_id: monitorId, ...cleared })).toBe(true);
    expect(isValidInput("create_monitor", { url: pageUrl, threshold: null })).toBe(false);

    const requests = stubFetch(() => Response.json({ id: monitorId }));
    await executors["gainflow.update_monitor"]!({ monitor_id: monitorId, ...cleared }, context);
    expect(requests[0]?.body).toEqual(cleared);
  });
});
