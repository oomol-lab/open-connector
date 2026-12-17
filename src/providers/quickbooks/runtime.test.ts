import type { ResolvedCredential } from "../../core/types.ts";

import { describe, expect, it, vi } from "vitest";
import { credentialValidators } from "./executors.ts";

describe("QuickBooks credential validation", () => {
  const companyInfo = Response.json({ CompanyInfo: { CompanyName: "Acme Books", Id: "9130" } });
  const oauthCredential: Extract<ResolvedCredential, { authType: "oauth2" }> = {
    authType: "oauth2",
    accessToken: "oauth-token",
    tokenType: "Bearer",
    providerSecret: { realmId: "9130", environment: "sandbox" },
    profile: { accountId: "oauth2", displayName: "OAuth Credential", grantedScopes: [] },
    metadata: {},
  };

  it("identifies an OAuth connection by company and uses the sandbox host", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => companyInfo.clone());
    const result = await credentialValidators.oauth2!(oauthCredential, { fetcher });
    expect(result).toEqual({ profile: { accountId: "9130", displayName: "Acme Books" } });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(new URL(String(url))).toMatchObject({
      origin: "https://sandbox-quickbooks.api.intuit.com",
      pathname: "/v3/company/9130/companyinfo/9130",
    });
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer oauth-token");
  });

  it("preserves an unknown upstream 401 without forcing credential recovery during validation", async () => {
    const fetcher = async () => Response.json({}, { status: 401 });
    await expect(credentialValidators.oauth2!(oauthCredential, { fetcher })).rejects.toMatchObject({
      status: 401,
      code: "provider_error",
    });
  });

  it("rejects a connection without a company and an unknown environment", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      credentialValidators.oauth2!({ ...oauthCredential, providerSecret: {} }, { fetcher }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      credentialValidators.oauth2!(
        { ...oauthCredential, providerSecret: { realmId: "1", environment: "staging" } },
        { fetcher },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
