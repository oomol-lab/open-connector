import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const orcidId = "0000-0002-1825-0097";

const oauthCredential = {
  authType: "oauth2" as const,
  accessToken: "orcid-access-token",
  tokenType: "Bearer",
  profile: { accountId: orcidId, displayName: "Josiah Carberry", grantedScopes: [] },
  metadata: {},
};

function context(signal?: AbortSignal): ExecutionContext {
  return { getCredential: async () => oauthCredential, signal };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ORCID credentials", () => {
  it("validates OAuth with the OpenID userinfo endpoint", async () => {
    const result = await credentialValidators.oauth2!(
      {
        authType: "oauth2",
        accessToken: "orcid-access-token",
        tokenType: "Bearer",
        profile: { accountId: "oauth2", displayName: "OAuth Credential", grantedScopes: [] },
        metadata: { scope: "openid" },
      },
      {
        fetcher: async (url, init) => {
          expect(url.toString()).toBe("https://orcid.org/oauth/userinfo");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer orcid-access-token");
          return Response.json({
            sub: "0000-0002-1825-0097",
            name: "Josiah Carberry",
            given_name: "Josiah",
            family_name: "Carberry",
          });
        },
      },
    );

    expect(result).toMatchObject({
      profile: { accountId: "0000-0002-1825-0097", displayName: "Josiah Carberry" },
      metadata: { validationEndpoint: "https://orcid.org/oauth/userinfo" },
    });
  });
});

describe("ORCID requests", () => {
  it.each([
    { upstream: 401, status: 401 },
    { upstream: 429, status: 429 },
    { upstream: 404, status: 400 },
  ])("keeps the mapped status for a non-JSON $upstream response", async ({ upstream, status }) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("upstream error", { status: upstream }));

    await expect(credentialValidators.oauth2!(oauthCredential, { fetcher })).rejects.toMatchObject({
      status,
      message: "ORCID userinfo request failed",
      details: "upstream error",
    });
  });

  it("reports a non-JSON success response as invalid JSON", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("<html></html>"));

    await expect(credentialValidators.oauth2!(oauthCredential, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "ORCID userinfo returned invalid JSON",
    });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(credentialValidators.oauth2!(oauthCredential, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "ORCID userinfo request failed: fetch failed",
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
      credentialValidators.oauth2!(oauthCredential, { fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({ status: 504, message: "ORCID userinfo request timed out" });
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
    void executors["orcid.get_works"]({ orcidId }, context()).then(onResult);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(onResult).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ message: "ORCID request timed out" }),
      }),
    );
  });

  it.each(["orcid.get_record", "orcid.get_works"] as const)(
    "encodes the ORCID iD as one path segment in %s",
    async (action) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ group: [] }));
      vi.stubGlobal("fetch", fetcher);
      const suffix = action === "orcid.get_record" ? "record" : "works";

      await expect(executors[action]({ orcidId: `https://orcid.org/${orcidId}` }, context())).resolves.toMatchObject({
        ok: true,
      });
      await executors[action]({ orcidId: `${orcidId}/email?x=` }, context());

      expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
        `https://pub.orcid.org/v3.0/${orcidId}/${suffix}`,
        `https://pub.orcid.org/v3.0/${orcidId}%2FEMAIL%3FX%3D/${suffix}`,
      ]);

      await expect(executors[action]({ orcidId: ".." }, context())).resolves.toMatchObject({ ok: false });
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );
});
