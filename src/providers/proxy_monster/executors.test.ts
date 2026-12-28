import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { describe, expect, it } from "vitest";
import { credentialValidators, proxyMonsterActionHandlers } from "./executors.ts";

function refusing(status: number, code: string, headers?: HeadersInit): ApiKeyProviderContext {
  const error = { code, message: "Refused.", request_id: "req_1" };
  return { apiKey: "pm_live_key", fetcher: async () => Response.json({ error }, { status, headers }) };
}

describe("proxy.monster", () => {
  it("keeps a service ID inside its path segment and sends only the given options", async () => {
    let requested = "";
    await proxyMonsterActionHandlers.get_proxy_list(
      { service_id: "a/b?c", quantity: 2, country: "US" },
      {
        apiKey: "pm_live_key",
        fetcher: async (url) => {
          requested = String(url);
          return Response.json({ lines: [] });
        },
      },
    );

    expect(requested).toBe(
      "https://dashboard.proxy.monster/api/v1/services/a%2Fb%3Fc/proxy-list?quantity=2&country=US",
    );
  });

  it("reports a refused token as authorization during execution and as a field error during validation", async () => {
    const context = refusing(401, "unauthorized");
    await expect(proxyMonsterActionHandlers.get_account({}, context)).rejects.toMatchObject({
      status: 401,
      message: "Refused.",
    });
    await expect(
      credentialValidators.apiKey!({ apiKey: context.apiKey, values: {} }, { fetcher: context.fetcher }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("keeps the retry delay of a rate limited request", async () => {
    const context = refusing(429, "rate_limited", { "retry-after": "7" });
    await expect(proxyMonsterActionHandlers.list_services({}, context)).rejects.toMatchObject({
      status: 429,
      details: { retryAfterSeconds: 7 },
    });
  });
});
