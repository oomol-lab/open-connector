import type { AssetsBinding, R2BucketBinding, R2ObjectBinding } from "../server/cloudflare/cloudflare-bindings.ts";
import type { CloudflareEnv } from "../server/cloudflare/cloudflare-env.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { provider as linearProvider } from "../providers/linear/definition.ts";
import { SqliteD1Database } from "../server/storage/d1/test-database.ts";
import worker from "./cloudflare-worker.ts";

const unusedR2: R2BucketBinding = {
  async put(): Promise<unknown> {
    throw new Error("Unexpected R2 put");
  },
  async get(): Promise<R2ObjectBinding | null> {
    throw new Error("Unexpected R2 get");
  },
  async delete(): Promise<void> {
    throw new Error("Unexpected R2 delete");
  },
  async list(): Promise<{ objects: { key: string }[]; truncated: boolean }> {
    throw new Error("Unexpected R2 list");
  },
};

function createAssets(): AssetsBinding {
  const files: Record<string, unknown> = {
    "/catalog/index.json": { version: 1, providerCount: 1, chunks: ["apps-0000.json"] },
    "/catalog/apps-0000.json": [linearProvider],
  };
  return {
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (!(pathname in files)) return new Response("not found", { status: 404 });
      return Response.json(files[pathname]);
    },
  };
}

function createExecutionContext(): Parameters<typeof worker.fetch>[2] {
  return {
    waitUntil() {},
    passThroughOnException() {},
  };
}

describe("custom Cloudflare Worker entry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("exposes splitwise, gamba_qwen4, and linear.run_query and executes end-to-end through D1", async () => {
    const db = new SqliteD1Database();
    const env: CloudflareEnv = {
      DB: db,
      TRANSIT_FILES: unusedR2,
      ASSETS: createAssets(),
      OOMOL_CONNECT_ADMIN_TOKEN: "test-admin-token",
      OOMOL_CONNECT_RUNTIME_TOKEN: "test-runtime-token",
    };
    const origin = "https://custom-worker.example.com";

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.href === "https://secure.splitwise.com/api/v3.0/get_current_user") {
          return Response.json({
            user: { id: 777, first_name: "Test", last_name: "User", default_currency: "HKD" },
          });
        }
        if (url.origin + url.pathname === "https://secure.splitwise.com/api/v3.0/get_expenses") {
          return Response.json({
            expenses: [{ id: 9001, description: "Coffee", cost: "48.00", currency_code: "HKD" }],
          });
        }
        if (url.href === "https://llm.example.com/v1/models") {
          return Response.json({ object: "list", data: [{ id: "qwen4-local" }] });
        }
        if (url.href === "https://api.linear.app/graphql") {
          return Response.json({
            data: {
              viewer: { id: "usr-1", name: "Nicholas" },
              issues: { nodes: [{ identifier: "TS-1", title: "Verify worker" }] },
            },
          });
        }
        if (url.href === "https://llm.example.com/v1/chat/completions") {
          return Response.json({
            id: "chatcmpl-99",
            choices: [{ message: { role: "assistant", content: "OK" } }],
          });
        }
        if (url.href === "https://llm.example.com/v1/audio/transcriptions") {
          return Response.json({ text: "Lunch 68 dollars on HSBC" });
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const request = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
      worker.fetch(
        new Request(`${origin}${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            authorization: "Bearer test-runtime-token",
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
        createExecutionContext(),
      );

    try {
      const swSearch = await request("/v1/actions/search?q=splitwise&limit=20");
      expect(swSearch.status).toBe(200);
      const swSearchData = (await swSearch.json()) as {
        data: { results?: Array<{ id: string }> } | Array<{ id: string }>;
      };
      const swActionIds = (
        Array.isArray(swSearchData.data) ? swSearchData.data : (swSearchData.data.results ?? [])
      ).map((item) => item.id);
      expect(swActionIds).toEqual(
        expect.arrayContaining([
          "splitwise.get_current_user",
          "splitwise.get_groups",
          "splitwise.get_group",
          "splitwise.get_friends",
          "splitwise.get_expenses",
          "splitwise.get_expense",
          "splitwise.create_expense",
          "splitwise.update_expense",
          "splitwise.delete_expense",
        ]),
      );

      const qwenSearch = await request("/v1/actions/search?q=gamba_qwen4&limit=20");
      expect(qwenSearch.status).toBe(200);
      const qwenSearchData = (await qwenSearch.json()) as {
        data: { results?: Array<{ id: string }> } | Array<{ id: string }>;
      };
      const qwenActionIds = (
        Array.isArray(qwenSearchData.data) ? qwenSearchData.data : (qwenSearchData.data.results ?? [])
      ).map((item) => item.id);
      expect(qwenActionIds).toEqual(
        expect.arrayContaining([
          "gamba_qwen4.list_models",
          "gamba_qwen4.chat_completions",
          "gamba_qwen4.audio_transcriptions",
          "gamba_qwen4.responses",
        ]),
      );

      const swConnect = await worker.fetch(
        new Request(`${origin}/v1/connections/splitwise/connect/api-key`, {
          method: "POST",
          headers: {
            "authorization": "Bearer test-admin-token",
            "content-type": "application/json",
          },
          body: JSON.stringify({ apiKey: "sw-live-token" }),
        }),
        env,
        createExecutionContext(),
      );
      expect(swConnect.status).toBe(200);

      const qwenConnect = await worker.fetch(
        new Request(`${origin}/v1/connections/gamba_qwen4/connect/api-key`, {
          method: "POST",
          headers: {
            "authorization": "Bearer test-admin-token",
            "content-type": "application/json",
          },
          body: JSON.stringify({ apiKey: "qwen-live-token", extra: { baseUrl: "https://llm.example.com" } }),
        }),
        env,
        createExecutionContext(),
      );
      expect(qwenConnect.status).toBe(200);

      const linearConnect = await worker.fetch(
        new Request(`${origin}/v1/connections/linear/connect/api-key`, {
          method: "POST",
          headers: {
            "authorization": "Bearer test-admin-token",
            "content-type": "application/json",
          },
          body: JSON.stringify({ apiKey: "lin_api_test_key" }),
        }),
        env,
        createExecutionContext(),
      );
      expect(linearConnect.status).toBe(200);

      const apps = ((await (await request("/v1/apps")).json()) as { data: Array<{ service: string; alias: string }> })
        .data;
      const swAlias = apps.find((app) => app.service === "splitwise")!.alias;
      const qwenAlias = apps.find((app) => app.service === "gamba_qwen4")!.alias;
      const linearAlias = apps.find((app) => app.service === "linear")!.alias;

      const linearQuery = await request(
        "/v1/actions/linear.run_query",
        { input: { query: "{ issues(first: 1) { nodes { identifier title } } }" } },
        { "x-oo-connector-alias": linearAlias },
      );
      expect(linearQuery.status).toBe(200);
      expect((await linearQuery.json()).data).toEqual({
        data: {
          viewer: { id: "usr-1", name: "Nicholas" },
          issues: { nodes: [{ identifier: "TS-1", title: "Verify worker" }] },
        },
      });

      const swExpenses = await request(
        "/v1/actions/splitwise.get_expenses",
        { input: { updated_after: "2026-12-01T00:00:00Z", limit: 10 } },
        { "x-oo-connector-alias": swAlias },
      );
      expect(swExpenses.status).toBe(200);
      expect((await swExpenses.json()).data).toEqual({
        expenses: [{ id: 9001, description: "Coffee", cost: "48.00", currency_code: "HKD" }],
      });

      const qwenChat = await request(
        "/v1/actions/gamba_qwen4.chat_completions",
        {
          input: {
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Ping" },
                  { type: "input_audio", input_audio: { data: "bTRhLWJ5dGVz", format: "m4a" } },
                ],
              },
            ],
          },
        },
        { "x-oo-connector-alias": qwenAlias },
      );
      expect(qwenChat.status).toBe(200);
      expect((await qwenChat.json()).data).toEqual({
        id: "chatcmpl-99",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      });

      const qwenTranscribe = await request(
        "/v1/actions/gamba_qwen4.audio_transcriptions",
        {
          input: {
            file: { name: "lunch.m4a", content_base64: "bTRhLWJ5dGVz" },
            language: "en",
          },
        },
        { "x-oo-connector-alias": qwenAlias },
      );
      expect(qwenTranscribe.status).toBe(200);
      expect((await qwenTranscribe.json()).data).toEqual({
        text: "Lunch 68 dollars on HSBC",
      });

      const qwenProxyTranscribe = await request(
        "/v1/proxy/gamba_qwen4",
        {
          method: "POST",
          endpoint: "/audio/transcriptions",
          body: {
            file: { name: "lunch.m4a", content_base64: "bTRhLWJ5dGVz" },
          },
        },
        { "x-oo-connector-alias": qwenAlias },
      );
      expect(qwenProxyTranscribe.status).toBe(200);
      expect((await qwenProxyTranscribe.json()).data).toMatchObject({
        status: 200,
        data: { text: "Lunch 68 dollars on HSBC" },
      });
    } finally {
      db.close();
    }
  });
});
