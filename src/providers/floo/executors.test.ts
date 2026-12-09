import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { flooActionHandlers } from "./executors.ts";

describe("floo list_apps", () => {
  it("sends the API key as a Bearer token and returns the app page", async () => {
    const seen: { url?: string; authorization?: string | null } = {};
    const fetcher = stubFlooResponse(
      {
        apps: [{ id: "app-1", name: "demo", org_id: "org-1", status: "live" }],
        total: 1,
        page: 1,
        per_page: 20,
      },
      seen,
    );

    const result = await flooActionHandlers.list_apps!({ page: 1, per_page: 20 }, { apiKey: "floo_test", fetcher });

    expect(seen.url).toBe("https://api.getfloo.com/v1/apps?page=1&per_page=20");
    expect(seen.authorization).toBe("Bearer floo_test");
    expect(result).toMatchObject({ total: 1, page: 1, per_page: 20 });
  });
});

describe("floo create_deploy", () => {
  it("posts the deploy body to the app deploys endpoint", async () => {
    const seen: { url?: string; method?: string; body?: string } = {};
    const fetcher = stubFlooResponse(
      { id: "deploy-1", app_id: "app-1", status: "queued", created_at: "2026-12-09T00:00:00Z" },
      seen,
    );

    const result = await flooActionHandlers.create_deploy!(
      { app_id: "app-1", branch: "main" },
      { apiKey: "floo_test", fetcher },
    );

    expect(seen.url).toBe("https://api.getfloo.com/v1/apps/app-1/deploys");
    expect(seen.method).toBe("POST");
    expect(JSON.parse(seen.body ?? "{}")).toEqual({ branch: "main" });
    expect(result).toMatchObject({ deploy: { id: "deploy-1", status: "queued" } });
  });
});

function stubFlooResponse(
  payload: unknown,
  seen: { url?: string; authorization?: string | null; method?: string; body?: string },
): ProviderFetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.url = String(input);
    seen.method = init?.method ?? "GET";
    seen.body = typeof init?.body === "string" ? init.body : undefined;
    seen.authorization = new Headers(init?.headers).get("authorization");
    return new Response(JSON.stringify(payload), { status: 200 });
  };
}
