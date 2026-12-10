import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "igaming_tools:api-key", displayName: "iGaming Tools API Key", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const invalidKeyResponse = { detail: "invalid_token", code: "unauthorized" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("iGaming Tools", () => {
  it("validates the API key with a stats request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://i-gaming.tools/api/v1/stats/");
      expect(new Headers(init?.headers).get("authorization")).toBe("Token test-key");
      return Response.json({});
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toMatchObject({
      metadata: { validationEndpoint: "/stats/" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key as a connection field error with the upstream detail", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => Response.json(invalidKeyResponse, { status: 401 }) },
      ),
    ).rejects.toMatchObject({ status: 400, message: "invalid_token" });
  });

  it("asks the caller to reconnect when a stored key is rejected during execution", async () => {
    vi.stubGlobal("fetch", async () => Response.json(invalidKeyResponse, { status: 401 }));

    await expect(executors["igaming_tools.list_regulators"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "invalid_token" },
    });
  });
});
