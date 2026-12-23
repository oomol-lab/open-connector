import type { ExecutionContext } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialValidators, executors } from "./executors.ts";

const apiKeyCredential = {
  authType: "api_key" as const,
  apiKey: "helcim-token",
  values: {},
  profile: { accountId: "api_key", displayName: "Helcim API Token", grantedScopes: [] },
  metadata: {},
};

function context(signal?: AbortSignal): ExecutionContext {
  return { getCredential: async () => apiKeyCredential, signal };
}

function stubFetch(implementation: typeof fetch) {
  const fetcher = vi.fn<typeof fetch>(implementation);
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Helcim requests", () => {
  it("lists customers with the query filters", async () => {
    const fetcher = stubFetch(async () => Response.json([{ id: 7 }]));

    await expect(
      executors["helcim.list_customers"]({ search: "Ada", limit: 5, includeCards: true }, context()),
    ).resolves.toEqual({ ok: true, output: { customers: [{ id: 7 }] } });

    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe("https://api.helcim.com/v2/customers?search=Ada&limit=5&includeCards=yes");
    expect(new Headers(init?.headers).get("api-token")).toBe("helcim-token");
  });

  it.each([
    { status: 401, code: "authorization_failed" },
    { status: 429, code: "rate_limited" },
    { status: 503, code: "provider_error" },
  ])("keeps the status and text of a non-JSON $status response", async ({ status, code }) => {
    stubFetch(async () => new Response("upstream error", { status }));

    for (const run of [
      executors["helcim.list_customers"]({}, context()),
      executors["helcim.get_customer"]({ customerId: 7 }, context()),
    ]) {
      await expect(run).resolves.toEqual({
        ok: false,
        error: {
          code,
          message: `Helcim request failed with status ${status}`,
          details: { status, details: "upstream error" },
        },
      });
    }
  });

  it("keeps the JSON error payload", async () => {
    stubFetch(async () => Response.json({ errors: "Invalid customer" }, { status: 400 }));

    await expect(executors["helcim.list_customers"]({}, context())).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", details: { status: 400, details: { errors: "Invalid customer" } } },
    });
  });

  it.each([
    { action: "helcim.list_customers", input: {} },
    { action: "helcim.get_customer", input: { customerId: 7 } },
  ] as const)("reports a non-JSON success response as invalid JSON in $action", async ({ action, input }) => {
    stubFetch(async () => new Response("<html></html>"));

    await expect(executors[action](input, context())).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "Helcim returned invalid JSON", details: { status: 502 } },
    });
  });

  it("maps network failures to 502", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));

    await expect(credentialValidators.apiKey!(apiKeyCredential, { fetcher })).rejects.toMatchObject({
      status: 502,
      message: "Helcim request failed: fetch failed",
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
      credentialValidators.apiKey!(apiKeyCredential, { fetcher, signal: controller.signal }),
    ).rejects.toMatchObject({ status: 504, message: "Helcim request timed out" });
  });

  it("times out a stalled action request", async () => {
    vi.useFakeTimers();
    stubFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        }),
    );

    const onResult = vi.fn();
    void executors["helcim.list_customers"]({}, context()).then(onResult);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(onResult).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ message: "Helcim request timed out" }),
      }),
    );
  });
});
