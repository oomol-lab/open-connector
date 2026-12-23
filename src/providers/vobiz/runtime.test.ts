import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { proxy } from "./executors.ts";
import { validateVobizCredential, vobizActionHandlers } from "./runtime.ts";

const context = {
  authId: "MA_TESTACCT",
  authToken: "auth-token",
};

function capture(body: unknown, init: ResponseInit = {}) {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const fetcher: ProviderFetch = async (url, requestInit) => {
    calls.push({ url: new URL(String(url)), init: requestInit });
    return new Response(body === undefined ? null : JSON.stringify(body), init);
  };
  return { calls, fetcher };
}

describe("Vobiz actions", () => {
  it("sends the Auth ID and Auth Token headers and never returns the account secret", async () => {
    const { calls, fetcher } = capture({
      auth_id: "MA_TESTACCT",
      auth_secret: "do-not-leak",
      name: "Acme",
      account_type: "standard",
      postpaid: false,
      enabled: true,
      cps_limit: 11,
      concurrent_calls_limit: 10,
    });

    const account = await vobizActionHandlers.get_account({}, { ...context, fetcher });

    expect(account).toMatchObject({ authId: "MA_TESTACCT", name: "Acme", cpsLimit: 11, concurrentCallsLimit: 10 });
    expect(JSON.stringify(account)).not.toContain("do-not-leak");
    expect(calls[0]!.url.toString()).toBe("https://api.vobiz.ai/api/v1/auth/me");
    const headers = new Headers(calls[0]!.init?.headers);
    expect(headers.get("x-auth-id")).toBe("MA_TESTACCT");
    expect(headers.get("x-auth-token")).toBe("auth-token");
  });

  it("lists call records with Vobiz filter and pagination parameters", async () => {
    const { calls, fetcher } = capture({
      data: [
        {
          uuid: "aabbccdd-1234",
          call_direction: "outbound",
          caller_id_number: "+919876543210",
          destination_number: "+918012345678",
          hangup_cause: "NORMAL_CLEARING",
          duration: 47,
          billsec: 42,
          total_cost: 0.45,
          currency: "INR",
        },
      ],
      pagination: { page: 2, per_page: 1, total: 4500, pages: 4500, has_next: true },
    });

    await expect(
      vobizActionHandlers.list_calls(
        {
          fromNumber: "+919876543210",
          startDate: "2026-03-01",
          endDate: "2026-03-17",
          direction: "outbound",
          page: 2,
          perPage: 1,
        },
        { ...context, fetcher },
      ),
    ).resolves.toMatchObject({
      calls: [{ callUuid: "aabbccdd-1234", from: "+919876543210", to: "+918012345678", billSeconds: 42, cost: 0.45 }],
      page: 2,
      total: 4500,
      hasNext: true,
    });

    const url = calls[0]!.url;
    expect(url.pathname).toBe("/api/v1/Account/MA_TESTACCT/cdr");
    expect(url.searchParams.get("from_number")).toBe("+919876543210");
    expect(url.searchParams.get("start_date")).toBe("2026-03-01");
    expect(url.searchParams.get("end_date")).toBe("2026-03-17");
    expect(url.searchParams.get("call_direction")).toBe("outbound");
    expect(url.searchParams.get("per_page")).toBe("1");
  });

  it("rejects a date range with only one end", async () => {
    const { fetcher } = capture({});
    await expect(
      vobizActionHandlers.list_calls({ startDate: "2026-03-01" }, { ...context, fetcher }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("creates a call with a JSON body in Vobiz field names", async () => {
    const { calls, fetcher } = capture({ api_id: "api-1", request_uuid: "req-1", message: "Call fired" });

    await expect(
      vobizActionHandlers.create_call(
        {
          to: "+919876543210",
          from: "+918012345678",
          answerUrl: "https://example.com/answer",
          hangupUrl: "https://example.com/hangup",
          ringTimeout: 30,
        },
        { ...context, fetcher },
      ),
    ).resolves.toEqual({ requestUuid: "req-1", apiId: "api-1", message: "Call fired" });

    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/api/v1/Account/MA_TESTACCT/Call/");
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      from: "+918012345678",
      to: "+919876543210",
      answer_url: "https://example.com/answer",
      answer_method: "POST",
      hangup_url: "https://example.com/hangup",
      ring_timeout: 30,
    });
  });

  it("hangs up a live call and accepts the empty 204 response", async () => {
    const { calls, fetcher } = capture(undefined, { status: 204 });

    await expect(vobizActionHandlers.hangup_call({ callUuid: "call-1" }, { ...context, fetcher })).resolves.toEqual({
      callUuid: "call-1",
      hungUp: true,
    });
    expect(calls[0]!.init?.method).toBe("DELETE");
    expect(calls[0]!.url.pathname).toBe("/api/v1/Account/MA_TESTACCT/Call/call-1/");
  });

  it("lists phone numbers, balance and recordings", async () => {
    const numbers = capture({
      items: [{ e164: "+919876543210", voice_enabled: true, monthly_fee: 300 }],
      page: 1,
      per_page: 25,
      total: 1,
    });
    await expect(
      vobizActionHandlers.list_phone_numbers({}, { ...context, fetcher: numbers.fetcher }),
    ).resolves.toMatchObject({
      phoneNumbers: [{ e164: "+919876543210", voiceEnabled: true, monthlyFee: 300 }],
      total: 1,
    });
    expect(numbers.calls[0]!.url.pathname).toBe("/api/v1/Account/MA_TESTACCT/numbers");

    const balance = capture({ currency: "INR", balance: 450.5, available_balance: 400 });
    await expect(vobizActionHandlers.get_balance({}, { ...context, fetcher: balance.fetcher })).resolves.toMatchObject({
      currency: "INR",
      balance: 450.5,
      availableBalance: 400,
    });
    expect(balance.calls[0]!.url.pathname).toBe("/api/v1/Account/MA_TESTACCT/balance/INR");

    const recordings = capture({
      meta: { limit: 1, offset: 0, total_count: 721, next: "/v1/Account/MA_TESTACCT/Recording/?limit=1&offset=1" },
      objects: [
        {
          recording_id: "rec-1",
          call_uuid: "call-1",
          recording_url: "https://recordings.example/rec-1.mp3",
          recording_duration_ms: "7880.00000",
        },
      ],
    });
    await expect(
      vobizActionHandlers.list_recordings({ limit: 1 }, { ...context, fetcher: recordings.fetcher }),
    ).resolves.toMatchObject({
      recordings: [{ recordingId: "rec-1", callUuid: "call-1", durationMs: 7880 }],
      totalCount: 721,
      hasNext: true,
    });
  });

  it("maps errors: message from JSON, 401 on execute, 400 on validate", async () => {
    const unauthorized: ProviderFetch = async () =>
      new Response(JSON.stringify({ error: "unauthorized", message: "Invalid authentication credentials" }), {
        status: 401,
      });

    await expect(vobizActionHandlers.get_account({}, { ...context, fetcher: unauthorized })).rejects.toMatchObject({
      status: 401,
      message: "Invalid authentication credentials",
    });
    await expect(validateVobizCredential(context, unauthorized)).rejects.toMatchObject({ status: 400 });

    const empty: ProviderFetch = async () => new Response("", { status: 503 });
    await expect(vobizActionHandlers.get_account({}, { ...context, fetcher: empty })).rejects.toMatchObject({
      status: 503,
      message: "Vobiz request failed with 503",
    });
  });

  it("reads the nested error envelope and reports malformed success bodies as upstream errors", async () => {
    const nested: ProviderFetch = async () =>
      new Response(JSON.stringify({ error: { code: 401, message: "Invalid authentication credentials" } }), {
        status: 401,
      });
    await expect(vobizActionHandlers.get_account({}, { ...context, fetcher: nested })).rejects.toMatchObject({
      status: 401,
      message: "Invalid authentication credentials",
    });

    const malformed: ProviderFetch = async () => new Response("<html>gateway</html>", { status: 200 });
    await expect(vobizActionHandlers.get_account({}, { ...context, fetcher: malformed })).rejects.toMatchObject({
      status: 502,
    });
  });

  it("rejects empty successful responses outside hangup and missing identifiers", async () => {
    const { fetcher } = capture(undefined, { status: 204 });
    await expect(validateVobizCredential(context, fetcher)).rejects.toMatchObject({ status: 502 });
    await expect(vobizActionHandlers.get_account({}, { ...context, fetcher })).rejects.toMatchObject({ status: 502 });
    for (const send of [fetcher, capture({}).fetcher]) {
      await expect(
        vobizActionHandlers.create_call(
          { from: "a", to: "b", answerUrl: "https://example.org/answer" },
          { ...context, fetcher: send },
        ),
      ).rejects.toMatchObject({ status: 502 });
      await expect(
        vobizActionHandlers.get_call({ callUuid: "call-1" }, { ...context, fetcher: send }),
      ).rejects.toMatchObject({ status: 502 });
    }
  });

  it.each([".", ".."])("rejects a dot segment %s before sending a request", async (value) => {
    const { fetcher, calls } = capture({});
    const ctx = { ...context, fetcher };
    await expect(vobizActionHandlers.get_call({ callUuid: value }, ctx)).rejects.toMatchObject({ status: 400 });
    await expect(vobizActionHandlers.hangup_call({ callUuid: value }, ctx)).rejects.toMatchObject({ status: 400 });
    await expect(vobizActionHandlers.get_balance({ currency: value }, ctx)).rejects.toMatchObject({ status: 400 });
    await expect(vobizActionHandlers.get_balance({}, { ...ctx, authId: value })).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("propagates a custom cancellation reason during error body reads", async () => {
    const controller = new AbortController();
    const fetcher: ProviderFetch = async () =>
      new Response(
        new ReadableStream(
          {
            pull(stream) {
              controller.abort(new Error("cancelled"));
              stream.error(controller.signal.reason);
            },
          },
          { highWaterMark: 0 },
        ),
        { status: 500 },
      );
    await expect(
      vobizActionHandlers.get_account({}, { ...context, fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("validates credentials into a readable profile", async () => {
    const { fetcher } = capture({ auth_id: "MA_TESTACCT", name: "Acme" });
    await expect(validateVobizCredential(context, fetcher)).resolves.toMatchObject({
      profile: { accountId: "MA_TESTACCT", displayName: "Acme" },
    });
  });
});

it.each(["/auth/me", "/auth/me?x=1", "https://api.vobiz.ai/api/v1/auth/me", "/Account/MA_test/"])(
  "blocks account details before looking up credentials for %s",
  async (endpoint) => {
    const result = await proxy(
      { method: "GET", endpoint },
      {
        getCredential: async () => {
          throw Error("unexpected credential access");
        },
      },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  },
);
