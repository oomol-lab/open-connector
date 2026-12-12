import type { OAuthClientConfig } from "../../oauth/oauth-client-config-service.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { createProviderFetch, ProviderDispatchRequestError } from "../provider-runtime.ts";
import { withingsActions } from "./actions.ts";
import { oauth } from "./oauth.ts";
import { fetchWithingsAccountProfile, withingsActionHandlers } from "./runtime.ts";

describe("Withings measurement requests", () => {
  it("scales the reported value by its exponent and normalizes each row", async () => {
    const requests: string[] = [];
    const output = await withingsActionHandlers.get_measurements!(
      { meastypes: [1, 6], startdate: 1735689600, enddate: 1735776000 },
      context(
        recordingFetcher(requests, {
          status: 0,
          body: {
            updatetime: 1735777000,
            timezone: "Asia/Tokyo",
            measuregrps: [
              {
                grpid: 12345,
                attrib: 0,
                date: 1735693200,
                measures: [
                  { type: 1, value: 72400, unit: -3 },
                  { type: 6, value: 1820, unit: -2 },
                ],
              },
            ],
            more: 0,
          },
        }),
      ),
    );

    expect(requests).toEqual(["https://wbsapi.withings.net/measure"]);
    expect(output).toEqual({
      measurements: [
        {
          measuredAt: "2025-01-01T01:00:00.000Z",
          timestamp: 1735693200,
          groupId: 12345,
          attribution: 0,
          meastype: 1,
          name: "Weight",
          unit: "kg",
          value: 72.4,
        },
        {
          measuredAt: "2025-01-01T01:00:00.000Z",
          timestamp: 1735693200,
          groupId: 12345,
          attribution: 0,
          meastype: 6,
          name: "Fat Ratio",
          unit: "%",
          value: 18.2,
        },
      ],
      timezone: "Asia/Tokyo",
      updatetime: 1735777000,
      more: false,
      nextOffset: null,
    });
  });

  it("sends the filter fields as a form body and returns the next page cursor", async () => {
    const bodies: string[] = [];
    const output = await withingsActionHandlers.get_measurements!(
      { meastypes: [1], lastupdate: 1735689600, offset: 10, category: 1 },
      context(formRecordingFetcher(bodies, { status: 0, body: { measuregrps: [], more: 1, offset: 20 } })),
    );

    expect(bodies).toEqual(["meastypes=1&lastupdate=1735689600&offset=10&category=1&action=getmeas"]);
    expect(output).toMatchObject({ more: true, nextOffset: 20 });
  });

  it("returns an ambiguous group with its attribution code", async () => {
    const output = await withingsActionHandlers.get_measurements!(
      {},
      context(
        jsonFetcher({
          status: 0,
          body: {
            measuregrps: [
              { grpid: 1, attrib: 1, date: 1735693200, measures: [{ type: 1, value: 55000, unit: -3 }] },
              { grpid: 2, attrib: 0, date: 1735693300, measures: [{ type: 1, value: 72400, unit: -3 }] },
            ],
          },
        }),
      ),
    );

    // attrib 1 means the reading may belong to another user, not that it does,
    // so both groups come back and the caller decides.
    expect(output).toMatchObject({
      measurements: [
        { groupId: 1, attribution: 1, value: 55 },
        { groupId: 2, attribution: 0, value: 72.4 },
      ],
    });
  });

  it("reads a measure group whose numbers arrive as strings", async () => {
    const output = await withingsActionHandlers.get_measurements!(
      {},
      context(
        jsonFetcher({
          status: 0,
          body: {
            updatetime: "1735777000",
            measuregrps: [
              // The numeric strings must parse, including the attribution code.
              { grpid: "1", attrib: "1", date: "1735693200", measures: [{ type: "1", value: "55000", unit: "-3" }] },
              { grpid: "2", attrib: "0", date: "1735693300", measures: [{ type: "1", value: "72400", unit: "-3" }] },
            ],
            more: "1",
            offset: "200",
          },
        }),
      ),
    );

    expect(output).toMatchObject({
      measurements: [
        { groupId: 1, attribution: 1, timestamp: 1735693200, value: 55 },
        { groupId: 2, attribution: 0, timestamp: 1735693300, value: 72.4 },
      ],
      updatetime: 1735777000,
      more: true,
      nextOffset: 200,
    });
  });

  it("keeps a measurement whose group has no date instead of failing the page", async () => {
    const output = await withingsActionHandlers.get_measurements!(
      {},
      context(
        jsonFetcher({
          status: 0,
          body: {
            measuregrps: [
              { grpid: 1, attrib: 0, date: 1735693200, measures: [{ type: 1, value: 72400, unit: -3 }] },
              { grpid: 2, attrib: 0, measures: [{ type: 1, value: 70000, unit: -3 }] },
            ],
          },
        }),
      ),
    );

    expect(output).toMatchObject({
      measurements: [
        { groupId: 1, measuredAt: "2025-01-01T01:00:00.000Z", timestamp: 1735693200 },
        { groupId: 2, measuredAt: null, timestamp: null, value: 70 },
      ],
    });
  });

  it("asks for real measurements when category is omitted", async () => {
    const bodies: string[] = [];
    await withingsActionHandlers.get_measurements!(
      {},
      context(formRecordingFetcher(bodies, { status: 0, body: { measuregrps: [] } })),
    );

    expect(bodies).toEqual(["category=1&action=getmeas"]);
  });

  it("reports an unknown measurement type instead of dropping it", async () => {
    const output = await withingsActionHandlers.get_measurements!(
      { meastypes: [999] },
      context(
        jsonFetcher({
          status: 0,
          body: { measuregrps: [{ date: 1735693200, measures: [{ type: 999, value: 5, unit: 0 }] }] },
        }),
      ),
    );

    expect(output).toMatchObject({ measurements: [{ name: "Measure type 999", unit: null, value: 5 }] });
  });
});

describe("Withings envelope errors", () => {
  it("maps a non-zero status to a provider error that keeps the status and message", async () => {
    await expect(
      withingsActionHandlers.get_measurements!(
        {},
        context(jsonFetcher({ status: 601, body: {}, error: "Too Many Requests" })),
      ),
    ).rejects.toMatchObject({ status: 429, message: "Withings request failed (status 601): Too Many Requests" });
  });

  it.each([343, 401])("treats a rejected token (status %i) during validation as invalid input", async (status) => {
    await expect(
      fetchWithingsAccountProfile("bad-token", jsonFetcher({ status, body: {}, error: "invalid_token" })),
    ).rejects.toMatchObject({ status: 400, message: `Withings request failed (status ${status}): invalid_token` });
  });

  it("keeps an intermediary's HTTP status instead of calling it a malformed body", async () => {
    const fetcher: ProviderFetch = async () =>
      new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain" } });

    await expect(withingsActionHandlers.get_measurements!({}, context(fetcher))).rejects.toMatchObject({
      status: 429,
      message: "Withings measure request failed with HTTP 429",
    });
  });

  it("keeps Retry-After and the rate-limit code on a 429", async () => {
    const fetcher: ProviderFetch = async () =>
      new Response("Too Many Requests", { status: 429, headers: { "retry-after": "42" } });

    await expect(withingsActionHandlers.get_measurements!({}, context(fetcher))).rejects.toMatchObject({
      status: 429,
      details: { retryAfterSeconds: 42 },
    });
  });

  it.each([343, 401])("maps an execute-phase bad token (status %i) to 401", async (status) => {
    await expect(
      withingsActionHandlers.get_measurements!({}, context(jsonFetcher({ status, body: {}, error: "invalid_token" }))),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("maps Withings' own timeout and invalid-parameter statuses", async () => {
    await expect(
      withingsActionHandlers.get_measurements!({}, context(jsonFetcher({ status: 522, body: {} }))),
    ).rejects.toMatchObject({ status: 504 });
    await expect(
      withingsActionHandlers.get_measurements!({}, context(jsonFetcher({ status: 503, body: {} }))),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("reports a malformed envelope as an upstream failure", async () => {
    await expect(withingsActionHandlers.get_user_info!({}, context(jsonFetcher({ user: {} })))).rejects.toMatchObject({
      status: 502,
    });
  });
});

describe("Withings user profile", () => {
  it("identifies the account by name and reports the profile fields", async () => {
    const result = await fetchWithingsAccountProfile(
      "withings-token",
      jsonFetcher({
        status: 0,
        body: {
          user: {
            id: 3537173,
            firstname: "Hibiki",
            lastname: "Ohtsuka",
            shortname: "HIB",
            gender: 0,
            birthdate: 631152000,
            timezone: "Asia/Tokyo",
            created: 1409841457,
            firstmeasure: { weight: "2013-08-27", activity: "2014-08-14" },
          },
        },
      }),
    );

    expect(result.profile).toEqual({ accountId: "3537173", displayName: "Hibiki Ohtsuka" });
    expect(result.metadata).toMatchObject({ withingsUserId: "3537173", timezone: "Asia/Tokyo", gender: "male" });
  });

  it("falls back to the short name when no full name is set", async () => {
    const result = await fetchWithingsAccountProfile(
      "withings-token",
      jsonFetcher({ status: 0, body: { user: { userid: 7, shortname: "HIB" } } }),
    );

    expect(result.profile).toEqual({ accountId: "7", displayName: "HIB" });
  });

  it("reads gender, birthdate, and created when Withings sends them as strings", async () => {
    const result = await withingsActionHandlers.get_user_info!(
      {},
      context(
        jsonFetcher({
          status: 0,
          body: {
            user: { id: "757555", gender: "0", birthdate: "1331274198", created: "1331274198" },
          },
        }),
      ),
    );

    // The profile endpoint reports these as numeric strings for some accounts;
    // reading them as numbers silently dropped them.
    expect(result).toMatchObject({
      userId: "757555",
      gender: "male",
      birthdate: "2012-03-09T06:23:18.000Z",
      createdAt: "2012-03-09T06:23:18.000Z",
    });
  });

  it("keeps a profile field null when Withings omits it", async () => {
    const result = await withingsActionHandlers.get_user_info!(
      {},
      context(jsonFetcher({ status: 0, body: { user: { id: 757555, created: 1331274198 } } })),
    );

    // The public getinfo payload often carries only id/created/firstmeasure.
    expect(result).toMatchObject({
      userId: "757555",
      firstName: null,
      gender: null,
      birthdate: null,
      timezone: null,
      createdAt: "2012-03-09T06:23:18.000Z",
    });
  });
});

describe("Withings activity requests", () => {
  it("normalizes the activity rows and keeps the raw heart rate fields", async () => {
    const bodies: string[] = [];
    const output = await withingsActionHandlers.list_activity!(
      { startDate: "2026-08-01", endDate: "2026-08-02" },
      context(
        formRecordingFetcher(bodies, {
          status: 0,
          body: {
            activities: [
              {
                date: "2026-08-01",
                timezone: "Asia/Tokyo",
                steps: 6200,
                distance: 3.4,
                totalcalories: 2100,
                hr_average: 72,
                hr_min: 55,
                hr_max: 121,
              },
            ],
            more: true,
            offset: 200,
          },
        }),
      ),
    );

    expect(bodies).toEqual([
      "startdateymd=2026-08-01&enddateymd=2026-08-02&data_fields=steps%2Cdistance%2Celevation%2Csoft%2Cmoderate%2Cintense%2Cactive%2Ccalories%2Ctotalcalories%2Chr_average%2Chr_min%2Chr_max&action=getactivity",
    ]);
    expect(output).toMatchObject({
      activities: [
        {
          date: "2026-08-01",
          steps: 6200,
          distance: 3.4,
          totalcalories: 2100,
          hrAverage: 72,
          hrMin: 55,
          hrMax: 121,
        },
      ],
      more: true,
      nextOffset: 200,
    });
  });

  it("accepts the bare activity object Withings returns for a single day", async () => {
    const output = await withingsActionHandlers.list_activity!(
      { startDate: "2026-08-01", endDate: "2026-08-01" },
      context(jsonFetcher({ status: 0, body: { date: "2026-08-01", steps: 6200, timezone: "Asia/Tokyo" } })),
    );

    expect(output).toMatchObject({
      activities: [{ date: "2026-08-01", steps: 6200, timezone: "Asia/Tokyo" }],
      more: false,
      nextOffset: null,
    });
  });

  it("sends every normalized activity field when dataFields is omitted", async () => {
    const bodies: string[] = [];
    await withingsActionHandlers.list_activity!(
      { startDate: "2026-08-01", endDate: "2026-08-07" },
      context(formRecordingFetcher(bodies, { status: 0, body: { activities: [] } })),
    );

    // `getactivity` returns only the listed fields, so the default must be explicit.
    expect(bodies).toEqual([
      "startdateymd=2026-08-01&enddateymd=2026-08-07&data_fields=steps%2Cdistance%2Celevation%2Csoft%2Cmoderate%2Cintense%2Cactive%2Ccalories%2Ctotalcalories%2Chr_average%2Chr_min%2Chr_max&action=getactivity",
    ]);
  });

  it("rejects a reversed date window", async () => {
    await expect(
      withingsActionHandlers.list_activity!(
        { startDate: "2026-08-10", endDate: "2026-08-01" },
        context(jsonFetcher({ status: 0, body: { activities: [] } })),
      ),
    ).rejects.toMatchObject({ status: 400, message: "endDate must not be earlier than startDate" });
  });

  it("reports null nextOffset on the last page even though Withings echoes offset", async () => {
    const output = await withingsActionHandlers.get_measurements!(
      {},
      context(jsonFetcher({ status: 0, body: { measuregrps: [], more: 0, offset: 0 } })),
    );

    expect(output).toMatchObject({ more: false, nextOffset: null });
  });
});

describe("Withings token requests", () => {
  it("unwraps the token envelope and keeps the rotated refresh token", async () => {
    const bodies: string[] = [];
    const result = await oauth.refreshAccessToken!({
      refreshToken: "old-refresh",
      clientConfig: clientConfig(),
      metadata: {},
      fetcher: formRecordingFetcher(bodies, {
        status: 0,
        body: {
          userid: 3537173,
          access_token: "new-access",
          refresh_token: "new-refresh",
          scope: "user.metrics,user.activity",
          expires_in: 10800,
          token_type: "Bearer",
        },
      }),
      createError: (message) => new Error(message),
    });

    expect(bodies).toEqual([
      "action=requesttoken&grant_type=refresh_token&refresh_token=old-refresh&client_id=client-1&client_secret=secret-1",
    ]);
    expect(result).toMatchObject({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      tokenType: "Bearer",
      metadata: { scope: "user.metrics,user.activity", userid: "3537173" },
    });
    expect(result.expiresAt).toBeDefined();
  });

  it("exchanges an authorization code and keeps a string userid", async () => {
    const bodies: string[] = [];
    const result = await oauth.exchangeCode!({
      code: "auth-code",
      clientConfig: clientConfig(),
      redirectUri: "https://localhost/oauth/callback",
      tokenUrl: "https://wbsapi.withings.net/v2/oauth2",
      fetcher: formRecordingFetcher(bodies, {
        status: 0,
        body: {
          // Withings documents `userid` as a string on the token response.
          userid: "3537173",
          access_token: "access-1",
          refresh_token: "refresh-1",
          scope: "user.metrics,user.activity",
          expires_in: "10800",
          token_type: "Bearer",
        },
      }),
      createError: (message) => new Error(message),
    });

    expect(bodies).toEqual([
      "action=requesttoken&grant_type=authorization_code&code=auth-code&redirect_uri=https%3A%2F%2Flocalhost%2Foauth%2Fcallback&client_id=client-1&client_secret=secret-1",
    ]);
    expect(result).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      tokenType: "Bearer",
      metadata: { userid: "3537173", expires_in: 10800, scope: "user.metrics,user.activity" },
    });
    expect(result.expiresAt).toBeDefined();
  });

  it("reports a non-zero token status without echoing the body", async () => {
    await expect(
      oauth.exchangeCode!({
        code: "auth-code",
        clientConfig: clientConfig(),
        redirectUri: "https://localhost/callback",
        tokenUrl: "https://wbsapi.withings.net/v2/oauth2",
        fetcher: jsonFetcher({ status: 503, body: {}, error: "invalid client id/secret" }),
        createError: (message) => new Error(message),
      }),
    ).rejects.toThrow(/status 503: invalid client id\/secret/);
  });

  it("keeps the transport failure cause when the fetch rejects", async () => {
    const failure = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENETUNREACH" } });
    await expect(
      oauth.refreshAccessToken!({
        refreshToken: "old-refresh",
        clientConfig: clientConfig(),
        metadata: {},
        fetcher: async () => {
          throw failure;
        },
        createError: (message) => new Error(message),
      }),
    ).rejects.toThrow(
      "Withings token request failed without an HTTP response: TypeError: fetch failed (cause: ENETUNREACH)",
    );
  });

  it("reports the transport cause through the production guarded fetch", async () => {
    // Production passes `providerFetch`, whose transport mapper replaces the raw
    // TypeError with a ProviderRequestError that keeps the platform code but not
    // the name or message (undici embeds the target host there). DNS validation
    // is skipped so the test does not depend on the environment's resolver.
    const failure = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENETUNREACH" } });
    await expect(
      oauth.refreshAccessToken!({
        refreshToken: "old-refresh",
        clientConfig: clientConfig(),
        metadata: {},
        fetcher: createProviderFetch({
          skipDnsValidation: true,
          fetch: async () => {
            throw failure;
          },
        }),
        createError: (message) => new Error(message),
      }),
    ).rejects.toThrow(
      "Withings token request failed without an HTTP response: provider network request failed (ENETUNREACH)",
    );
  });

  it("keeps a dispatch denial's status, code and retryAfterSeconds", async () => {
    await expect(
      oauth.refreshAccessToken!({
        refreshToken: "old-refresh",
        clientConfig: clientConfig(),
        metadata: {},
        fetcher: async () => {
          throw new ProviderDispatchRequestError(30);
        },
        createError: (message) => new Error(message),
      }),
    ).rejects.toMatchObject({ status: 429, code: "rate_limited", details: { retryAfterSeconds: 30 } });
  });
});

function clientConfig(): OAuthClientConfig {
  return { service: "withings", clientId: "client-1", clientSecret: "secret-1", extra: {}, secretExtra: {} };
}

function context(fetcher: ProviderFetch): OAuthProviderContext {
  return { accessToken: "withings-token", fetcher };
}

function jsonFetcher(payload: unknown, status = 200): ProviderFetch {
  return async () => Response.json(payload, { status });
}

function recordingFetcher(requests: string[], payload: unknown, status = 200): ProviderFetch {
  return async (input) => {
    requests.push(input instanceof Request ? input.url : input.toString());
    return Response.json(payload, { status });
  };
}

function formRecordingFetcher(bodies: string[], payload: unknown, status = 200): ProviderFetch {
  return async (_input, init) => {
    bodies.push(String(init?.body));
    return Response.json(payload, { status });
  };
}

describe("Withings input schema", () => {
  const action = (name: string) => withingsActions.find((candidate) => candidate.name === name)!;

  it("rejects lastupdate together with a measurement date window", () => {
    // The handler no longer guards this, so the schema has to.
    const measurements = action("get_measurements");
    expect(validateActionInput(measurements, { lastupdate: 1, startdate: 2 }).valid).toBe(false);
    expect(validateActionInput(measurements, { lastupdate: 1, enddate: 2 }).valid).toBe(false);
    expect(validateActionInput(measurements, { lastupdate: 1 }).valid).toBe(true);
    expect(validateActionInput(measurements, { startdate: 1, enddate: 2 }).valid).toBe(true);
  });

  it("rejects lastupdate together with an activity date range", () => {
    const activity = action("list_activity");
    expect(validateActionInput(activity, { startDate: "2026-08-01", endDate: "2026-08-02", lastupdate: 1 }).valid).toBe(
      false,
    );
    expect(validateActionInput(activity, { lastupdate: 1, startDate: "2026-08-01" }).valid).toBe(false);
    expect(validateActionInput(activity, { startDate: "2026-08-01", endDate: "2026-08-02" }).valid).toBe(true);
    expect(validateActionInput(activity, { lastupdate: 1 }).valid).toBe(true);
  });
});
