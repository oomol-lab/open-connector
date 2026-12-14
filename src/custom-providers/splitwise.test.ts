import type { ExecutionContext, ResolvedCredential } from "../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { splitwise, splitwiseApiBaseUrl } from "./splitwise.ts";

function createApiKeyContext(apiKey = "sw-test-key"): ExecutionContext {
  const credential: ResolvedCredential = {
    authType: "api_key",
    apiKey,
    values: { apiKey },
    metadata: {},
    profile: { accountId: "1", displayName: "Test User", grantedScopes: [] },
  };
  return {
    getCredential: async (service) => (service === "splitwise" ? credential : undefined),
  };
}

describe("splitwise custom provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("validates an API key via GET /get_current_user and extracts user profile metadata", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        user: {
          id: 4201,
          first_name: "Ada",
          last_name: "Lovelace",
          email: "ada@example.com",
          default_currency: "HKD",
          locale: "en",
        },
      }),
    );
    const mod = await splitwise.load();
    const result = await mod.credentialValidators!.apiKey!(
      { apiKey: "sw-secret", values: { apiKey: "sw-secret" } },
      { fetcher },
    );

    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${splitwiseApiBaseUrl}/get_current_user`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sw-secret");
    expect(result).toEqual({
      profile: {
        accountId: "4201",
        displayName: "Ada Lovelace",
        email: "ada@example.com",
      },
      metadata: {
        validationEndpoint: "/get_current_user",
        defaultCurrency: "HKD",
        locale: "en",
      },
    });
  });

  it("rejects invalid Splitwise API keys during credential validation", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: "Invalid API key" }, { status: 401 }));
    const mod = await splitwise.load();
    await expect(
      mod.credentialValidators!.apiKey!({ apiKey: "bad", values: { apiKey: "bad" } }, { fetcher }),
    ).rejects.toMatchObject({
      status: 401,
      message: "Invalid API key",
    });
  });

  it("rejects validation when get_current_user response omits user.id", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ user: {} }));
    const mod = await splitwise.load();
    await expect(
      mod.credentialValidators!.apiKey!({ apiKey: "sw-key", values: { apiKey: "sw-key" } }, { fetcher }),
    ).rejects.toMatchObject({
      status: 502,
      message: "Splitwise get_current_user response is missing user.id",
    });
  });

  it("executes get_current_user, get_groups, get_group, get_friends, and get_expense", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/get_current_user")) return Response.json({ user: { id: 1 } });
      if (path.endsWith("/get_groups")) return Response.json({ groups: [{ id: 10, name: "Home" }] });
      if (path.endsWith("/get_group/10")) return Response.json({ group: { id: 10, name: "Home" } });
      if (path.endsWith("/get_friends")) return Response.json({ friends: [{ id: 2, first_name: "Bob" }] });
      if (path.endsWith("/get_expense/99")) return Response.json({ expense: { id: 99, cost: "50.00" } });
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetcher);

    const mod = await splitwise.load();
    const ctx = createApiKeyContext();

    expect(await mod.executors["splitwise.get_current_user"]!({}, ctx)).toEqual({
      ok: true,
      output: { user: { id: 1 } },
    });
    expect(await mod.executors["splitwise.get_groups"]!({}, ctx)).toEqual({
      ok: true,
      output: { groups: [{ id: 10, name: "Home" }] },
    });
    expect(await mod.executors["splitwise.get_group"]!({ id: 10 }, ctx)).toEqual({
      ok: true,
      output: { group: { id: 10, name: "Home" } },
    });
    expect(await mod.executors["splitwise.get_friends"]!({}, ctx)).toEqual({
      ok: true,
      output: { friends: [{ id: 2, first_name: "Bob" }] },
    });
    expect(await mod.executors["splitwise.get_expense"]!({ id: 99 }, ctx)).toEqual({
      ok: true,
      output: { expense: { id: 99, cost: "50.00" } },
    });
  });

  it("passes query parameters on get_expenses including updated_after, group_id=0, and pagination", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ expenses: [{ id: 101 }] }));
    vi.stubGlobal("fetch", fetcher);

    const mod = await splitwise.load();
    const result = await mod.executors["splitwise.get_expenses"]!(
      {
        group_id: 0,
        friend_id: 77,
        dated_after: "2026-01-01T00:00:00Z",
        updated_after: "2026-02-01T12:00:00Z",
        limit: 100,
        offset: 0,
      },
      createApiKeyContext(),
    );

    expect(result).toEqual({ ok: true, output: { expenses: [{ id: 101 }] } });
    const calledUrl = new URL(String(fetcher.mock.calls[0]![0]));
    expect(calledUrl.origin + calledUrl.pathname).toBe(`${splitwiseApiBaseUrl}/get_expenses`);
    expect(calledUrl.searchParams.get("group_id")).toBe("0");
    expect(calledUrl.searchParams.get("friend_id")).toBe("77");
    expect(calledUrl.searchParams.get("dated_after")).toBe("2026-01-01T00:00:00Z");
    expect(calledUrl.searchParams.get("updated_after")).toBe("2026-02-01T12:00:00Z");
    expect(calledUrl.searchParams.get("limit")).toBe("100");
    expect(calledUrl.searchParams.get("offset")).toBe("0");
  });

  it("serializes numeric cost and flattens users array on create_expense", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ expenses: [{ id: 500, description: "Dinner", cost: "120.50" }], errors: {} }),
    );
    vi.stubGlobal("fetch", fetcher);

    const mod = await splitwise.load();
    const result = await mod.executors["splitwise.create_expense"]!(
      {
        cost: 120.5,
        description: "Dinner",
        currency_code: "HKD",
        group_id: 10,
        users: [
          { user_id: 1, paid_share: 120.5, owed_share: "60.25" },
          { user_id: 2, paid_share: 0, owed_share: 60.25 },
        ],
      },
      createApiKeyContext(),
    );

    expect(result.ok).toBe(true);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${splitwiseApiBaseUrl}/create_expense`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      cost: "120.50",
      description: "Dinner",
      currency_code: "HKD",
      group_id: 10,
      users__0__user_id: 1,
      users__0__paid_share: "120.50",
      users__0__owed_share: "60.25",
      users__1__user_id: 2,
      users__1__paid_share: "0.00",
      users__1__owed_share: "60.25",
    });
  });

  it("treats HTTP 200 responses with non-empty Splitwise errors as invalid_input", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        expenses: [],
        errors: { base: ["Total owed shares do not match cost"] },
      }),
    );
    vi.stubGlobal("fetch", fetcher);

    const mod = await splitwise.load();
    const result = await mod.executors["splitwise.create_expense"]!(
      { cost: "50.00", description: "Lunch", split_equally: true, group_id: 10 },
      createApiKeyContext(),
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "Splitwise rejected request: Total owed shares do not match cost",
      },
    });
  });

  it("updates and deletes expenses and rejects delete_expense when success is false", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ expenses: [{ id: 500, description: "Updated" }], errors: {} }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ success: false, errors: { base: ["Already deleted"] } }));
    vi.stubGlobal("fetch", fetcher);

    const mod = await splitwise.load();
    const ctx = createApiKeyContext();

    const updated = await mod.executors["splitwise.update_expense"]!(
      { id: 500, description: "Updated", cost: "88.00" },
      ctx,
    );
    expect(updated.ok).toBe(true);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${splitwiseApiBaseUrl}/update_expense/500`);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
      description: "Updated",
      cost: "88.00",
    });

    const deleted = await mod.executors["splitwise.delete_expense"]!({ id: 500 }, ctx);
    expect(deleted).toEqual({ ok: true, output: { success: true } });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${splitwiseApiBaseUrl}/delete_expense/500`);

    const failedDelete = await mod.executors["splitwise.delete_expense"]!({ id: 500 }, ctx);
    expect(failedDelete).toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        message: "Splitwise rejected request: Already deleted",
      },
    });
  });

  it("maps HTTP 429 with Retry-After to rate_limited and forwards proxy calls with Bearer auth", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: "Rate limit exceeded" }, { status: 429, headers: { "retry-after": "15" } }),
      )
      .mockResolvedValueOnce(Response.json({ categories: [{ id: 1, name: "Utilities" }] }));
    vi.stubGlobal("fetch", fetcher);

    const mod = await splitwise.load();
    const ctx = createApiKeyContext("proxy-key");

    const rateLimited = await mod.executors["splitwise.get_friends"]!({}, ctx);
    expect(rateLimited).toMatchObject({
      ok: false,
      error: {
        code: "rate_limited",
        message: "Rate limit exceeded",
        details: {
          status: 429,
          details: { retryAfterSeconds: 15 },
        },
      },
    });

    const proxied = await mod.proxy!({ method: "GET", endpoint: "/get_categories" }, ctx);
    expect(proxied).toMatchObject({
      ok: true,
      response: {
        status: 200,
        data: { categories: [{ id: 1, name: "Utilities" }] },
      },
    });
    const [proxyUrl, proxyInit] = fetcher.mock.calls[1]!;
    expect(String(proxyUrl)).toBe(`${splitwiseApiBaseUrl}/get_categories`);
    expect(new Headers(proxyInit?.headers).get("authorization")).toBe("Bearer proxy-key");
  });
});
