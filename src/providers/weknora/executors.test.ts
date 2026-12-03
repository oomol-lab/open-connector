import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";
import type { Schema } from "@cfworker/json-schema";

import { Validator } from "@cfworker/json-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { withProviderNetworkPolicy } from "../../core/provider-network-policy.ts";
import { weknoraActions } from "./actions.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";
import { normalizeWeKnoraApiBaseUrl } from "./runtime.ts";

const defaultBaseUrl = "https://weknora.example.com";

function createCredential(
  overrides: {
    apiKey?: string;
    values?: Record<string, string>;
    metadata?: Record<string, unknown>;
  } = {},
): ResolvedCredential {
  return {
    authType: "api_key",
    apiKey: overrides.apiKey ?? "sk-weknora-test",
    values: { baseUrl: defaultBaseUrl, ...overrides.values },
    metadata: overrides.metadata ?? {},
    profile: { accountId: "weknora:weknora.example.com:tenant:1", displayName: "Acme Workspace", grantedScopes: [] },
  };
}

function createContext(
  credential: ResolvedCredential = createCredential(),
  extra: Pick<ExecutionContext, "signal" | "transitFiles"> = {},
): ExecutionContext {
  return {
    getCredential: async () => credential,
    ...extra,
  };
}

function jsonResponse(payload: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Response(JSON.stringify(payload), { ...init, headers });
}

function validateOutput(actionName: string, output: unknown): boolean {
  const action = weknoraActions.find((item) => item.name === actionName);
  if (!action) {
    throw new Error(`Missing WeKnora action ${actionName}`);
  }
  return new Validator(action.outputSchema as Schema, "2020-12", false).validate(output).valid;
}

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("normalizeWeKnoraApiBaseUrl", () => {
  it("appends /api/v1 once and strips trailing slashes, query strings, and fragments", () => {
    expect(normalizeWeKnoraApiBaseUrl("https://weknora.example.com/")).toBe("https://weknora.example.com/api/v1");
    expect(normalizeWeKnoraApiBaseUrl("https://weknora.example.com/subpath/?foo=1#bar")).toBe(
      "https://weknora.example.com/subpath/api/v1",
    );
    expect(normalizeWeKnoraApiBaseUrl("https://weknora.example.com/api/v1/")).toBe(
      "https://weknora.example.com/api/v1",
    );
  });

  it("rejects embedded credentials and unsafe targets", () => {
    expect(() => normalizeWeKnoraApiBaseUrl("https://user:pass@weknora.example.com")).toThrow(
      /must not include credentials/i,
    );
    expect(() => normalizeWeKnoraApiBaseUrl("http://127.0.0.1:8080")).toThrow();
    expect(() => normalizeWeKnoraApiBaseUrl("http://169.254.169.254")).toThrow();
    expect(() => normalizeWeKnoraApiBaseUrl("http://10.0.0.5:8080", false)).toThrow();
  });

  it("permits RFC 1918 targets only when private network access is enabled", () => {
    expect(normalizeWeKnoraApiBaseUrl("http://10.0.0.5:8080", true)).toBe("http://10.0.0.5:8080/api/v1");
    expect(() => normalizeWeKnoraApiBaseUrl("http://127.0.0.1:8080", true)).toThrow();
    expect(() => normalizeWeKnoraApiBaseUrl("http://169.254.169.254", true)).toThrow();
  });
});

describe("WeKnora credential validation", () => {
  it.each([
    { status: "ok" },
    { success: false, data: { tenant: { id: 7 } } },
    { success: true, data: {} },
    { success: true, data: { user: { id: " " }, tenant: { id: 0 } } },
  ])("rejects an unverified identity even when a tenant was supplied: %j", async (payload) => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "key", values: { baseUrl: defaultBaseUrl, tenantId: "42" } },
        { fetcher: async () => Response.json(payload) },
      ),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("accepts a verified user without a workspace", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "key", values: { baseUrl: defaultBaseUrl } },
        { fetcher: async () => Response.json({ success: true, data: { user: { id: "user-1" }, tenant: null } }) },
      ),
    ).resolves.toMatchObject({ profile: { accountId: "weknora:weknora.example.com:user-1" } });
  });

  it("validates against GET /api/v1/auth/me and records workspace profile metadata", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://weknora.example.com/api/v1/auth/me");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-api-key")).toBe("sk-live");
      expect(headers.get("x-tenant-id")).toBeNull();
      return jsonResponse({
        success: true,
        data: {
          user: { id: "user-1", username: "bot", email: "bot@example.com" },
          tenant: { id: 7, name: "Engineering KB" },
        },
      });
    });

    const result = await credentialValidators.apiKey!(
      { apiKey: "sk-live", values: { baseUrl: defaultBaseUrl } },
      { fetcher },
    );

    expect(result).toEqual({
      profile: {
        accountId: "weknora:weknora.example.com:tenant:7",
        displayName: "Engineering KB",
      },
      metadata: {
        baseUrl: "https://weknora.example.com/api/v1",
        apiBaseUrl: "https://weknora.example.com/api/v1",
        validationEndpoint: "/auth/me",
        resolvedTenantId: "7",
        tenantName: "Engineering KB",
        userId: "user-1",
        username: "bot",
      },
    });
  });

  it("sends X-Tenant-ID when tenantId is provided and rejects non-positive values", async () => {
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("x-tenant-id")).toBe("42");
      return jsonResponse({ success: true, data: { tenant: { id: 42, name: "Platform Target" } } });
    });

    const result = await credentialValidators.apiKey!(
      { apiKey: "sk-platform", values: { baseUrl: defaultBaseUrl, tenantId: "42" } },
      { fetcher },
    );
    expect(result).toMatchObject({ metadata: { tenantId: "42" } });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sk-platform", values: { baseUrl: defaultBaseUrl, tenantId: "0" } },
        { fetcher },
      ),
    ).rejects.toMatchObject({ status: 400, message: "tenantId must be a positive integer." });
  });

  it("maps documented invalid key and missing-workspace responses to HTTP 400 during validation", async () => {
    const invalidKeyFetch: typeof fetch = async () =>
      jsonResponse({ error: "Unauthorized: invalid API key" }, { status: 401 });
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad", values: { baseUrl: defaultBaseUrl } },
        { fetcher: invalidKeyFetch },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });

    const tenantRequiredFetch: typeof fetch = async () =>
      jsonResponse(
        { error: "Workspace required: platform API keys must send X-Tenant-ID", code: "TENANT_REQUIRED" },
        { status: 409 },
      );
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sk-platform", values: { baseUrl: defaultBaseUrl } },
        { fetcher: tenantRequiredFetch },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });

    const wrongTenantFetch: typeof fetch = async () =>
      jsonResponse({ error: "Forbidden: workspace API key cannot switch workspaces" }, { status: 403 });
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sk-ws", values: { baseUrl: defaultBaseUrl, tenantId: "99" } },
        { fetcher: wrongTenantFetch },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input" });

    const ambiguous401Fetch: typeof fetch = async () =>
      jsonResponse({ error: "Gateway rejected request" }, { status: 401 });
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "sk-ws", values: { baseUrl: defaultBaseUrl } },
        { fetcher: ambiguous401Fetch },
      ),
    ).rejects.toMatchObject({ status: 401, code: "provider_error" });
  });

  it("allows private-network validation when the runtime policy enables private network access", async () => {
    const fetcher = vi.fn(async () => jsonResponse({ success: true, data: { tenant: { id: 1, name: "LAN KB" } } }));

    const result = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
      credentialValidators.apiKey!({ apiKey: "sk-lan", values: { baseUrl: "http://192.168.1.20:8080" } }, { fetcher }),
    );

    expect(result).toMatchObject({ profile: { displayName: "LAN KB" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("WeKnora actions", () => {
  it("blocks private and loopback fileUrl uploads even when runtime policy allows private network access", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const lanCredential = createCredential({ values: { baseUrl: "http://10.0.0.5:8080" } });
    const privateDownload = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
      executors["weknora.upload_knowledge_file"]!(
        { knowledgeBaseId: "kb-1", fileUrl: "http://10.0.0.9/internal.pdf" },
        createContext(lanCredential),
      ),
    );
    expect(privateDownload).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    const loopbackDownload = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
      executors["weknora.upload_knowledge_file"]!(
        { knowledgeBaseId: "kb-1", fileUrl: "http://127.0.0.1/secret.txt" },
        createContext(lanCredential),
      ),
    );
    expect(loopbackDownload).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("assembles SSE events in ask_knowledge for both knowledge-chat and agent-chat", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        urls.push(String(input));
        const sse = [
          'event: message\ndata: {"response_type":"agent_query","session_id":"s-1","assistant_message_id":"m-9"}',
          'event: message\ndata: {"response_type":"heartbeat"}',
          'event: message\ndata: {"response_type":"thinking","content":"Checking policy..."}',
          'event: message\ndata: {"response_type":"references","knowledge_references":[{"id":"c-1","content":"7-day refund","knowledge_id":"k-1","score":0.95}]}',
          'event: message\ndata: {"response_type":"answer","content":"You can request a refund "}',
          'event: message\ndata: {"response_type":"answer","content":"within 7 days.","data":{"truncated":true}}',
          'event: message\ndata: {"response_type":"complete","done":true,"finish_reason":"length","usage":{"total_tokens":120}}',
        ].join("\n\n");
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
      }),
    );

    const qaResult = await executors["weknora.ask_knowledge"]!(
      { sessionId: "s-1", query: "What is the refund policy?", knowledgeBaseIds: ["kb-1"], resourceUrls: "public" },
      createContext(),
    );
    expect(qaResult).toEqual({
      ok: true,
      output: {
        sessionId: "s-1",
        assistantMessageId: "m-9",
        answer: "You can request a refund within 7 days.",
        thinking: "Checking policy...",
        references: [{ id: "c-1", content: "7-day refund", knowledge_id: "k-1", score: 0.95 }],
        usage: { total_tokens: 120 },
        finishReason: "length",
        truncated: true,
      },
    });
    expect(validateOutput("ask_knowledge", qaResult.output)).toBe(true);
    expect(urls[0]).toBe("https://weknora.example.com/api/v1/knowledge-chat/s-1?resource_urls=public");

    const agentResult = await executors["weknora.ask_knowledge"]!(
      { sessionId: "s-1", query: "Analyze Q1", agentEnabled: true, agentId: "agent-1" },
      createContext(),
    );
    expect(agentResult).toEqual(qaResult);
    expect(urls[1]).toBe("https://weknora.example.com/api/v1/agent-chat/s-1");
  });

  it("maps SSE error events in ask_knowledge to provider_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const sse = 'event: message\ndata: {"response_type":"error","done":true,"content":"Model unavailable"}\n\n';
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
      }),
    );

    const result = await executors["weknora.ask_knowledge"]!({ sessionId: "s-1", query: "Hello" }, createContext());
    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "Model unavailable" },
    });
  });
});

describe("WeKnora proxy and error mapping", () => {
  it("forwards x-api-key and optional x-tenant-id while keeping error classification consistent", async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), headers: new Headers(init?.headers) });
        return jsonResponse({ success: true, data: [] });
      }),
    );

    const withTenant = await proxy(
      { method: "GET", endpoint: "/knowledge-bases" },
      createContext(createCredential({ values: { baseUrl: defaultBaseUrl, tenantId: "5" } })),
    );
    expect(withTenant.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://weknora.example.com/api/v1/knowledge-bases");
    expect(calls[0]?.headers.get("x-api-key")).toBe("sk-weknora-test");
    expect(calls[0]?.headers.get("x-tenant-id")).toBe("5");

    const withoutTenant = await proxy(
      { method: "GET", endpoint: "/knowledge-bases", headers: { "x-tenant-id": "999" } },
      createContext(),
    );
    expect(withoutTenant.ok).toBe(true);
    expect(calls[1]?.headers.get("x-tenant-id")).toBeNull();
  });

  it.each([
    [401, { error: "Unauthorized: invalid API key" }, "authorization_failed", "Unauthorized: invalid API key"],
    [401, { success: false, error: { code: 1001, message: "Token expired" } }, "authorization_failed", "Token expired"],
    [401, { error: "Proxy challenge" }, "provider_error", "Proxy challenge"],
    [
      403,
      { error: "Forbidden: API key scope does not allow this operation" },
      "provider_error",
      "Forbidden: API key scope does not allow this operation",
    ],
    [409, { success: false, error: { code: 1005, message: "Duplicate file" } }, "invalid_input", "Duplicate file"],
    [429, { success: false, error: { code: 1006, message: "Too many requests" } }, "rate_limited", "Too many requests"],
  ])(
    "maps HTTP %i consistently across action and proxy routes",
    async (status, payload, expectedCode, expectedMessage) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(payload, {
            status: Number(status),
            headers: status === 429 ? { "retry-after": "15" } : undefined,
          }),
        ),
      );
      const context = createContext();

      const actionResult = await executors["weknora.list_knowledge_bases"]!({}, context);
      const proxyResult = await proxy({ method: "GET", endpoint: "/knowledge-bases" }, context);

      expect(actionResult).toMatchObject({ ok: false, error: { code: expectedCode, message: expectedMessage } });
      expect(proxyResult).toMatchObject({ ok: false, error: { code: expectedCode, message: expectedMessage } });
      if (status === 429) {
        expect(actionResult).toMatchObject({ ok: false, error: { details: { details: { retryAfterSeconds: 15 } } } });
        expect(proxyResult).toMatchObject({ ok: false, error: { details: { details: { retryAfterSeconds: 15 } } } });
      }
    },
  );
});
