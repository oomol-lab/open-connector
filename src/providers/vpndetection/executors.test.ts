import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

interface CapturedRequest {
  url: string;
  authorization: string | null;
}

function contextWithKey(apiKey?: string): ExecutionContext {
  const credential: ResolvedCredential = apiKey
    ? {
        authType: "api_key",
        apiKey,
        values: { apiKey },
        profile: { accountId: "vpndetection:vpnd_tes", displayName: "VPNDetection API Key", grantedScopes: [] },
        metadata: {},
      }
    : { authType: "no_auth" };
  return { getCredential: async () => credential };
}

function stubResponses(responses: Response[]): CapturedRequest[] {
  const requests: CapturedRequest[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    requests.push({ url: request.url, authorization: request.headers.get("authorization") });
    const response = responses.shift();
    if (!response) {
      throw new Error(`Unexpected VPNDetection request to ${request.url}`);
    }
    return response;
  });
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VPNDetection actions", () => {
  it("looks an address up without a key and with one", async () => {
    const requests = stubResponses([
      Response.json({ ip: "185.159.157.1", is_vpn: true, is_tor: false, is_relay: false }),
      Response.json({ ip: "2001:db8::1", is_vpn: false, is_hosting: true }),
    ]);

    await expect(
      executors["vpndetection.lookup_ip"]!({ ip: "185.159.157.1" }, contextWithKey()),
    ).resolves.toMatchObject({ ok: true, output: { is_vpn: true } });
    await expect(
      executors["vpndetection.lookup_ip"]!({ ip: "2001:db8::1" }, contextWithKey("vpnd_test_key")),
    ).resolves.toMatchObject({ ok: true, output: { is_hosting: true } });

    expect(requests).toEqual([
      { url: "https://api.vpndetection.io/185.159.157.1", authorization: null },
      { url: "https://api.vpndetection.io/2001%3Adb8%3A%3A1", authorization: "Bearer vpnd_test_key" },
    ]);
  });

  it.each([
    ["empty body", new Response(null, { status: 204 })],
    ["missing IP", Response.json({ is_vpn: false })],
    ["blank IP", Response.json({ ip: " " })],
  ])("rejects a lookup response with %s for both lookups and key validation", async (_case, response) => {
    stubResponses([response.clone(), response]);
    await expect(executors["vpndetection.lookup_ip"]!({ ip: "8.8.8.8" }, contextWithKey())).resolves.toMatchObject({
      ok: false,
      error: { details: { status: 502 } },
    });
    await expect(
      credentialValidators.apiKey!({ apiKey: "vpnd_test", values: { apiKey: "vpnd_test" } }, { fetcher: fetch }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("preserves omitted classification flags on a quota-limited response", async () => {
    const output = { ip: "8.8.8.8", is_tor: false, trial_expired: true };
    stubResponses([Response.json(output)]);
    await expect(executors["vpndetection.lookup_ip"]!({ ip: output.ip }, contextWithKey("vpnd_test"))).resolves.toEqual(
      {
        ok: true,
        output,
      },
    );
  });

  it("validates a key and rejects a bad one as input", async () => {
    stubResponses([
      Response.json({ ip: "8.8.8.8", is_vpn: false }),
      Response.json({ error: "invalid API key" }, { status: 401 }),
    ]);

    await expect(
      credentialValidators.apiKey!({ apiKey: "vpnd_good", values: { apiKey: "vpnd_good" } }, { fetcher: fetch }),
    ).resolves.toMatchObject({ profile: { displayName: "VPNDetection API Key" } });
    await expect(
      credentialValidators.apiKey!({ apiKey: "vpnd_bad", values: { apiKey: "vpnd_bad" } }, { fetcher: fetch }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
