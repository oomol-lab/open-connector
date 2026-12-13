import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executors } from "./executors.ts";

const context = { getCredential: async () => undefined };
let directory: string;
beforeEach(async () => {
  vi.stubEnv("OOMOL_CONNECT_ENABLE_AMAZON_ORDERS", "1");
  directory = await mkdtemp(join(tmpdir(), "amazon-orders-"));
  vi.stubEnv("OOMOL_CONNECT_DATA_DIR", directory);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

async function signIn(): Promise<void> {
  const state = join(directory, "amazon-orders");
  await mkdir(state);
  await writeFile(
    join(state, "session.json"),
    JSON.stringify({
      userAgent: "test",
      cookies: [
        { name: "session", value: "synthetic", path: "/" },
        { name: "old", value: "expired", path: "/", expires: 1 },
        { name: "other", value: "unrelated", path: "/private" },
      ],
    }),
  );
}

it("rejects missing login, foreign URLs and invalid cursors without network traffic", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(executors["amazon_orders.list_orders"]!({}, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "authorization_failed" },
  });
  await signIn();
  await expect(
    executors["amazon_orders.get_order"]!({ orderId: "https://invalid.example/" }, context),
  ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
  await expect(executors["amazon_orders.list_orders"]!({ cursor: "11" }, context)).resolves.toMatchObject({
    ok: false,
    error: { code: "invalid_input" },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it("requests only the buyer's page and never forwards the session to a redirect", async () => {
  await signIn();
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    expect(request.method).toBe("GET");
    const url = new URL(request.url);
    expect(url.origin + url.pathname).toBe("https://www.amazon.ca/your-orders/orders");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      timeFilter: "year-2021",
      householdMembers: "self",
      page: "2",
      startIndex: "20",
    });
    expect(request.headers.get("cookie")).toBe("session=synthetic");
    expect(request.redirect).toBe("manual");
    return new Response("secret", { status: 302, headers: { location: "https://example.org/ap/signin?secret" } });
  });
  vi.stubGlobal("fetch", fetcher);
  const result = await executors["amazon_orders.list_orders"]!({ year: 2021, cursor: "20" }, context);
  expect(result).toMatchObject({ ok: false, error: { code: "authorization_failed" } });
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("does not mistake throttled detail requests for purchases or disclose Amazon error pages", async () => {
  await signIn();
  const fetcher = vi.fn(async () => new Response("private upstream content", { status: 429 }));
  vi.stubGlobal("fetch", fetcher);
  const result = await executors["amazon_orders.get_order"]!({ orderId: "D01-1111111-2222222" }, context);
  expect(result).toMatchObject({ ok: false, error: { code: "rate_limited" } });
  expect(JSON.stringify(result)).not.toContain("private upstream content");
});

it("cancels oversized order pages before launching the parser", async () => {
  await signIn();
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }), { headers: { "content-length": "16777217" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  const result = await executors["amazon_orders.list_orders"]!({ year: 2021 }, context);
  expect(result).toMatchObject({ ok: false });
  expect(JSON.stringify(result)).toContain("Amazon order page exceeds");
  expect(cancel).toHaveBeenCalledOnce();
});

it("rejects all actions before accessing local data unless the host opts in", async () => {
  vi.stubEnv("OOMOL_CONNECT_ENABLE_AMAZON_ORDERS", undefined);
  const execute = Object.values(executors);
  expect(execute.length).toBeGreaterThan(0);
  for (const action of execute) {
    const result = await action({}, { getCredential: async () => undefined });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: expect.stringContaining("OOMOL_CONNECT_ENABLE_AMAZON_ORDERS") },
    });
  }
});
