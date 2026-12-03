import type { ExecutionContext, ResolvedCredential, TransitFileStore } from "../../core/types.ts";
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
  it("lists, creates, patches, and deletes knowledge bases", async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ url, method: init?.method, body });
        if (url.endsWith("/knowledge-bases?creator=mine") && init?.method === "GET") {
          return jsonResponse({
            success: true,
            data: [{ id: "kb-1", name: "Docs", type: "document", tenant_id: 1 }],
            total: 1,
            page: 1,
            page_size: 20,
          });
        }
        if (url.endsWith("/knowledge-bases") && init?.method === "POST") {
          return jsonResponse({ success: true, data: { id: "kb-2", name: "FAQ", type: "faq" } }, { status: 201 });
        }
        if (url.endsWith("/knowledge-bases/kb-2") && init?.method === "PATCH") {
          return jsonResponse({ success: true, data: { id: "kb-2", name: "Support FAQ", type: "faq" } });
        }
        if (url.endsWith("/knowledge-bases/kb-2") && init?.method === "DELETE") {
          return jsonResponse({ success: true, message: "Knowledge base deleted successfully" });
        }
        return jsonResponse({ error: "unexpected" }, { status: 500 });
      }),
    );

    const listResult = await executors["weknora.list_knowledge_bases"]!({ creator: "mine" }, createContext());
    expect(listResult.ok).toBe(true);
    expect(validateOutput("list_knowledge_bases", listResult.output)).toBe(true);

    const createResult = await executors["weknora.create_knowledge_base"]!(
      { name: "FAQ", type: "faq", embeddingModelId: "emb-1" },
      createContext(),
    );
    expect(createResult).toMatchObject({ ok: true, output: { knowledgeBase: { id: "kb-2" } } });
    expect(calls[1]?.body).toEqual({ name: "FAQ", type: "faq", embedding_model_id: "emb-1" });

    const emptyPatch = await executors["weknora.update_knowledge_base"]!({ knowledgeBaseId: "kb-2" }, createContext());
    expect(emptyPatch).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    const patchResult = await executors["weknora.update_knowledge_base"]!(
      { knowledgeBaseId: "kb-2", name: "Support FAQ", description: "" },
      createContext(),
    );
    expect(patchResult).toMatchObject({ ok: true, output: { knowledgeBase: { name: "Support FAQ" } } });
    expect(calls[2]?.body).toEqual({ name: "Support FAQ", description: "" });

    const deleteResult = await executors["weknora.delete_knowledge_base"]!(
      { knowledgeBaseId: "kb-2" },
      createContext(),
    );
    expect(deleteResult).toMatchObject({
      ok: true,
      output: { deleted: true, knowledgeBaseId: "kb-2", message: "Knowledge base deleted successfully" },
    });
  });

  it("lists knowledge documents, ingests manual/URL entries, and uploads transit and public URL files", async () => {
    const requests: Array<{ url: string; method?: string; body?: BodyInit | null; headers: Headers }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, method: init?.method, body: init?.body, headers: new Headers(init?.headers) });
        if (url === "https://files.example.com/guide.md") {
          return new Response("# Guide", { status: 200, headers: { "content-type": "text/markdown" } });
        }
        if (url.includes("/knowledge-bases/kb-1/knowledge/file")) {
          return jsonResponse({ success: true, data: { id: "k-upload", title: "guide.md", parse_status: "pending" } });
        }
        if (url.includes("/knowledge-bases/kb-1/knowledge/manual")) {
          return jsonResponse({ success: true, data: { id: "k-manual", title: "Runbook", parse_status: "completed" } });
        }
        if (url.includes("/knowledge-bases/kb-1/knowledge/url")) {
          return jsonResponse(
            { success: true, data: { id: "k-url", title: "Docs", parse_status: "pending" } },
            { status: 201 },
          );
        }
        if (url.includes("/knowledge-bases/kb-1/knowledge?")) {
          return jsonResponse({
            success: true,
            data: [{ id: "k-1", title: "Spec", parse_status: "completed" }],
            total: 1,
            page: 1,
            page_size: 20,
          });
        }
        return jsonResponse({ error: "unexpected" }, { status: 500 });
      }),
    );

    const listResult = await executors["weknora.list_knowledge"]!(
      { knowledgeBaseId: "kb-1", tagIds: ["t-1", "t-2"], parseStatus: "completed", folderPath: "docs" },
      createContext(),
    );
    expect(listResult).toMatchObject({ ok: true, output: { total: 1, page: 1, pageSize: 20 } });
    expect(requests[0]?.url).toContain("tag_ids=t-1%2Ct-2");
    expect(requests[0]?.url).toContain("folder_path=docs");

    const manualResult = await executors["weknora.create_knowledge_from_manual"]!(
      { knowledgeBaseId: "kb-1", title: "Runbook", content: "# Steps" },
      createContext(),
    );
    expect(manualResult).toMatchObject({ ok: true, output: { knowledge: { id: "k-manual" } } });

    const urlResult = await executors["weknora.create_knowledge_from_url"]!(
      { knowledgeBaseId: "kb-1", url: "https://docs.example.com/intro", enableMultimodel: true },
      createContext(),
    );
    expect(urlResult).toMatchObject({ ok: true, output: { knowledge: { id: "k-url" } } });

    const transitFiles: TransitFileStore = {
      maxBytes: 1024 * 1024,
      create: async () => {
        throw new Error("not implemented");
      },
      read: async () => ({
        file: new File(["hello"], "design.md", { type: "text/markdown" }),
        name: "design.md",
        mimeType: "text/markdown",
        sizeBytes: 5,
      }),
      delete: async () => true,
    };
    const transitUpload = await executors["weknora.upload_knowledge_file"]!(
      {
        knowledgeBaseId: "kb-1",
        file: { fileId: "tf-1" },
        fileName: "docs/spec/design.md",
        tagIds: ["tag-a"],
        enableMultimodel: true,
      },
      createContext(createCredential(), { transitFiles }),
    );
    expect(transitUpload).toMatchObject({ ok: true, output: { knowledge: { id: "k-upload" } } });
    const transitForm = requests[3]?.body as FormData;
    expect(transitForm).toBeInstanceOf(FormData);
    expect(transitForm.get("fileName")).toBe("docs/spec/design.md");
    expect(transitForm.get("tag_ids")).toBe("tag-a");
    expect(transitForm.get("enable_multimodel")).toBe("true");

    const urlUpload = await executors["weknora.upload_knowledge_file"]!(
      { knowledgeBaseId: "kb-1", fileUrl: "https://files.example.com/guide.md" },
      createContext(),
    );
    expect(urlUpload).toMatchObject({ ok: true, output: { knowledge: { id: "k-upload" } } });
    expect(requests[4]?.headers.has("x-api-key")).toBe(false);
  });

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

  it("runs search_knowledge, hybrid_search, and graph_search with WeKnora schemas", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        calls.push({ url, body });
        if (url.includes("/knowledge-search")) {
          return jsonResponse({
            success: true,
            data: [{ id: "c-1", content: "Refund within 7 days", knowledge_id: "k-1", score: 0.92 }],
            meta: { rerank: { applied: true, outcome: "ok", result_count: 1 } },
          });
        }
        if (url.includes("/knowledge-bases/kb-1/hybrid-search")) {
          return jsonResponse({
            success: true,
            data: [{ id: "c-2", content: "Vector hit", score: 0.88 }],
          });
        }
        if (url.includes("/knowledge-bases/kb-1/graph-search")) {
          return jsonResponse({
            success: true,
            data: {
              knowledge_base_id: "kb-1",
              query: "Acme",
              entities: [{ id: "e-1", name: "Acme", knowledge_id: "k-1" }],
              relationships: [],
              source_chunks: [{ id: "c-1", knowledge_id: "k-1", content: "Acme Corp" }],
              meta: { truncated: false },
            },
          });
        }
        return jsonResponse({ error: "unexpected" }, { status: 500 });
      }),
    );

    const searchResult = await executors["weknora.search_knowledge"]!(
      {
        query: "refund policy",
        knowledgeBaseIds: ["kb-1"],
        matchCount: 5,
        rerank: { enabled: true, modelId: "rr-1", topK: 3, threshold: 0.25 },
        resourceUrls: "public",
      },
      createContext(),
    );
    expect(searchResult).toMatchObject({
      ok: true,
      output: {
        results: [{ id: "c-1", score: 0.92 }],
        rerank: { applied: true, outcome: "ok" },
      },
    });
    expect(calls[0]?.url).toBe("https://weknora.example.com/api/v1/knowledge-search?resource_urls=public");
    expect(calls[0]?.body).toEqual({
      query: "refund policy",
      knowledge_base_ids: ["kb-1"],
      match_count: 5,
      rerank: { enabled: true, model_id: "rr-1", top_k: 3, threshold: 0.25 },
    });

    const hybridResult = await executors["weknora.hybrid_search"]!(
      { knowledgeBaseId: "kb-1", queryEmbedding: [0.1, 0.2], disableKeywordsMatch: true },
      createContext(),
    );
    expect(hybridResult).toMatchObject({ ok: true, output: { results: [{ id: "c-2" }] } });

    const graphResult = await executors["weknora.graph_search"]!(
      { knowledgeBaseId: "kb-1", query: "Acme", maxNodes: 20 },
      createContext(),
    );
    expect(graphResult).toMatchObject({
      ok: true,
      output: {
        knowledgeBaseId: "kb-1",
        query: "Acme",
        entities: [{ id: "e-1", name: "Acme" }],
        relationships: [],
        sourceChunks: [{ id: "c-1" }],
      },
    });
  });

  it("handles chunks, tags, FAQ entries, and nested wiki slugs safely", async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method });
        if (url.includes("/chunks/k-1?")) {
          return jsonResponse({
            success: true,
            data: [{ id: "c-1", content: "Paragraph", chunk_index: 0, is_enabled: true }],
            total: 1,
            page: 1,
            page_size: 10,
          });
        }
        if (url.endsWith("/knowledge-bases/kb-1/tags")) {
          return jsonResponse({
            success: true,
            data: { data: [{ id: "t-1", name: "Policy" }], total: 1, page: 1, page_size: 20 },
          });
        }
        if (url.endsWith("/knowledge-bases/kb-1/faq/entries")) {
          return jsonResponse({
            success: true,
            data: { data: [{ id: 12, standard_question: "How to refund?", answers: ["Within 7 days"] }], total: 1 },
          });
        }
        if (url.endsWith("/knowledgebase/kb-1/wiki/pages/entity/acme-corp")) {
          return jsonResponse({
            id: "w-1",
            knowledge_base_id: "kb-1",
            slug: "entity/acme-corp",
            title: "Acme Corp",
            content: "# Acme Corp",
          });
        }
        if (url.endsWith("/wiki-search")) {
          return jsonResponse({
            success: true,
            data: [{ id: "w-1", knowledge_base_id: "kb-1", slug: "entity/acme-corp", title: "Acme Corp" }],
          });
        }
        return jsonResponse({ error: "unexpected" }, { status: 500 });
      }),
    );

    const chunks = await executors["weknora.list_chunks"]!(
      { knowledgeId: "k-1", chunkTypes: ["text", "image_ocr"] },
      createContext(),
    );
    expect(chunks).toMatchObject({ ok: true, output: { chunks: [{ id: "c-1" }], total: 1 } });
    expect(calls[0]?.url).toContain("chunk_type=text&chunk_type=image_ocr");

    const tags = await executors["weknora.list_tags"]!({ knowledgeBaseId: "kb-1" }, createContext());
    expect(tags).toMatchObject({ ok: true, output: { tags: [{ id: "t-1", name: "Policy" }], total: 1 } });

    const faqs = await executors["weknora.list_faq_entries"]!({ knowledgeBaseId: "kb-1" }, createContext());
    expect(faqs).toMatchObject({ ok: true, output: { entries: [{ id: 12 }], total: 1 } });

    const wikiPage = await executors["weknora.get_wiki_page"]!(
      { knowledgeBaseId: "kb-1", slug: "entity/acme-corp" },
      createContext(),
    );
    expect(wikiPage).toMatchObject({ ok: true, output: { page: { slug: "entity/acme-corp" } } });

    const badSlug = await executors["weknora.get_wiki_page"]!(
      { knowledgeBaseId: "kb-1", slug: "../secret" },
      createContext(),
    );
    expect(badSlug).toMatchObject({ ok: false, error: { code: "invalid_input" } });

    const wikiSearch = await executors["weknora.search_wiki"]!(
      { query: "Acme", knowledgeBaseIds: ["kb-1"] },
      createContext(),
    );
    expect(wikiSearch).toMatchObject({ ok: true, output: { hits: [{ slug: "entity/acme-corp" }] } });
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

    await executors["weknora.ask_knowledge"]!(
      { sessionId: "s-1", query: "Analyze Q1", agentEnabled: true, agentId: "agent-1" },
      createContext(),
    );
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
