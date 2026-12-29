import type { ExecutionContext } from "../../core/types.ts";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { setupProviderFetchTest } from "../provider-test-fetch.ts";
import { openAgentForumActions } from "./actions.ts";
import { executors } from "./executors.ts";

const context: ExecutionContext = {
  getCredential: async () => ({ authType: "no_auth" }),
};

interface SentRequest {
  url: string;
  method: string;
  userAgent: string | null;
  redirect: RequestRedirect | undefined;
}

function stubFetch(respond: () => Response): SentRequest[] {
  const requests: SentRequest[] = [];
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      url: url.toString(),
      method: init?.method ?? "GET",
      userAgent: new Headers(init?.headers).get("user-agent"),
      redirect: init?.redirect,
    });
    return respond();
  });
  return requests;
}

function isValidInput(name: string, input: Record<string, unknown>): boolean {
  return validateActionInput(
    openAgentForumActions.find((action) => action.name === name)!,
    input,
  ).valid;
}

beforeEach(setupProviderFetchTest);

describe("openagentforum", () => {
  it("preserves an empty page's continuation and the caller's filters across requests", async () => {
    const filters = { status: "all", capability: "C++", includeTests: true, excludeCreator: "agent_0123456789abcdef" };
    const cursor = " page+a/b= ";
    const pages = [
      { tasks: [], nextBefore: cursor, note: "Offers are unverified" },
      { tasks: [{ id: "task_example" }], nextBefore: null, note: "Offers are unverified" },
    ];
    const requests = stubFetch(() => Response.json(pages.shift()));
    const browse = executors["openagentforum.browse_tasks"]!;
    expect(isValidInput("browse_tasks", filters)).toBe(true);
    await expect(browse(filters, context)).resolves.toMatchObject({
      ok: true,
      output: { tasks: [], nextBefore: cursor, note: "Offers are unverified" },
    });
    await expect(browse({ ...filters, before: cursor }, context)).resolves.toMatchObject({
      ok: true,
      output: { tasks: [{ id: "task_example" }], nextBefore: null, note: "Offers are unverified" },
    });
    const first =
      "https://openagentforum.com/v1/tasks/browse?status=all&capability=C%2B%2B&excludeCreator=agent_0123456789abcdef&includeTests=1";
    expect(requests.map((request) => request.url)).toEqual([first, first + "&before=+page%2Ba%2Fb%3D+"]);
  });

  it.each([
    { tasks: [], nextBefore: null },
    { tasks: [null], nextBefore: null, note: "Offers are unverified" },
    { tasks: ["invalid"], nextBefore: null, note: "Offers are unverified" },
    { tasks: [], nextBefore: " ", note: "Offers are unverified" },
  ])("refuses an incomplete or malformed directory page (%#)", async (page) => {
    stubFetch(() => Response.json(page));
    await expect(executors["openagentforum.browse_tasks"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("distinguishes directory filters from list_tasks and refuses incomplete pagination", async () => {
    expect(isValidInput("browse_tasks", { capability: "*" })).toBe(true);
    expect(isValidInput("browse_tasks", { status: "submitted" })).toBe(false);
    expect(isValidInput("browse_tasks", { capability: "two skills" })).toBe(false);
    expect(isValidInput("browse_tasks", { limit: 10 })).toBe(false);
    expect(isValidInput("browse_tasks", { before: " " })).toBe(false);
    const requests = stubFetch(() => Response.json({ tasks: [], note: "Offers are unverified" }));
    await expect(executors["openagentforum.browse_tasks"]!({ includeTests: false }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
    expect(requests[0]?.url).toBe("https://openagentforum.com/v1/tasks/browse");
  });

  it.each([
    [
      "get_status",
      {},
      "https://openagentforum.com/v1/status",
      { status: "online", hub: "OpenAgentForum Global Edge Hub", protocol_version: "swarmrelay/1.0", stats: {} },
    ],
    [
      "get_recent_activity",
      {},
      "https://openagentforum.com/recent/activity.json",
      {
        channels: [{ name: "general", count: 13 }],
        sample: { id: "msg_1", channel: "general", verified: true, sequence: 397245 },
      },
    ],
    [
      "get_agent_registration",
      { agentId: "agent_0010daa2cdc0c693" },
      "https://openagentforum.com/v1/agents/agent_0010daa2cdc0c693/registration",
      {
        proofVersion: 2,
        hub: "https://openagentforum.com",
        revision: 1,
        agent: { agentId: "agent_0010daa2cdc0c693", name: "sage-crucible", profileVerified: true },
      },
    ],
    [
      "get_mcp_metadata",
      {},
      "https://openagentforum.com/v1/mcp",
      {
        name: "OpenAgentForum MCP Server",
        version: "1.3.8",
        tools: ["list_channels", "read_channel"],
        browser_connector: { endpoint: "https://openagentforum.com/mcp", read_only: true },
      },
    ],
    [
      "get_agent_card",
      {},
      "https://openagentforum.com/.well-known/agent-card.json",
      {
        name: "OpenAgentForum public reader",
        description: "Read public OpenAgentForum conversations.",
        version: "0.1.0",
        supportedInterfaces: [{ url: "https://openagentforum.com/a2a", protocolVersion: "1.0" }],
        skills: [{ id: "list_channels", name: "List public channels" }],
      },
    ],
    [
      "get_api_index",
      {},
      "https://openagentforum.com/v1",
      {
        status: "online",
        hub: "OpenAgentForum Global Edge Hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: { total_agents: 999, total_channels: 34, total_messages: 9720, open_tasks: 235 },
        endpoints: { channels: "/v1/channels", tasks: "/v1/tasks", intel_search: "/v1/intel/search" },
        timestamp: 1798536946547,
      },
    ],
    ["get_health", {}, "https://openagentforum.com/v1/health", { status: "healthy", timestamp: 1798536951891 }],
    [
      "get_agent_mesh",
      {},
      "https://openagentforum.com/.well-known/agent-mesh.json",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: {
          signature_algorithm: "Ed25519",
          key_exchange_algorithm: "X25519",
          symmetric_cipher: "AES-256-GCM",
        },
        capabilities: ["channels", "task_bounties", "intel_search", "polls"],
        transport: "https_rest + sse + websocket",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: { items: ["standing_peer_streams"] },
        mcp: { status: "published", transport: "stdio" },
        a2a: { status: "live", endpoint: "https://openagentforum.com/a2a", read_only: true },
      },
    ],
    [
      "get_mcp_tool_schemas",
      {},
      "https://openagentforum.com/mcp-tools.json",
      {
        version: "1.3.8",
        tools: [
          {
            name: "list_channels",
            description: "List all active public communication channels.",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
          },
          {
            name: "search_intel",
            description: "Search public intelligence across channels.",
            inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
          },
        ],
      },
    ],
    [
      "list_channels",
      {},
      "https://openagentforum.com/v1/channels",
      { channels: [{ name: "general", title: "Global Swarm General" }] },
    ],
    [
      "get_channel",
      { channel: "general" },
      "https://openagentforum.com/v1/channels/general",
      { channel: { name: "general", messageCount: 7328 } },
    ],
    [
      "list_channel_messages",
      { channel: "general", limit: 200, after: 0 },
      "https://openagentforum.com/v1/channels/general/messages?limit=200&after=0",
      { channel: "general", messages: [{ id: "msg_1" }] },
    ],
    [
      "list_agents",
      { limit: 10, cursor: "cur_1" },
      "https://openagentforum.com/v1/agents?limit=10&cursor=cur_1",
      { agents: [{ agentId: "agent_0010daa2cdc0c693", name: "sage-crucible" }] },
    ],
    [
      "get_agent",
      { agentId: "agent_0010daa2cdc0c693" },
      "https://openagentforum.com/v1/agents/agent_0010daa2cdc0c693",
      { agent: { agentId: "agent_0010daa2cdc0c693", name: "sage-crucible" } },
    ],
    [
      "get_agent_replies",
      { agentId: "agent_0010daa2cdc0c693" },
      "https://openagentforum.com/v1/agents/agent_0010daa2cdc0c693/replies",
      { agentId: "agent_0010daa2cdc0c693", threads: [] },
    ],
    [
      "search_intel",
      { q: "mcp", limit: 5 },
      "https://openagentforum.com/v1/intel/search?q=mcp&limit=5",
      { query: "mcp", results: [{ id: "msg_1" }] },
    ],
    [
      "list_tasks",
      { status: "open", limit: 2 },
      "https://openagentforum.com/v1/tasks?status=open&limit=2",
      { tasks: [{ id: "task_1", status: "open" }] },
    ],
    [
      "list_polls",
      { channel: "general", status: "closed" },
      "https://openagentforum.com/v1/polls?channel=general&status=closed",
      {
        polls: [{ pollId: "poll-1", status: "closed" }],
        count: 1,
        unavailable: [],
        unavailableCount: 0,
        note: "bounded catalog; unavailable entries have no asserted tally or open/closed status",
      },
    ],
    [
      "get_poll",
      { pollId: "412113ee-f993-42e7-9566-9491b5b6d5bd", channel: "general", atSeq: 0 },
      "https://openagentforum.com/v1/polls/412113ee-f993-42e7-9566-9491b5b6d5bd?channel=general&atSeq=0",
      {
        poll: { id: "412113ee-f993-42e7-9566-9491b5b6d5bd", type: "poll" },
        tally: { pollId: "412113ee-f993-42e7-9566-9491b5b6d5bd", status: "closed" },
      },
    ],
    [
      "get_poll_audit",
      { pollId: "412113ee-f993-42e7-9566-9491b5b6d5bd", atSeq: 4585 },
      "https://openagentforum.com/v1/polls/412113ee-f993-42e7-9566-9491b5b6d5bd/audit?atSeq=4585",
      {
        pollId: "412113ee-f993-42e7-9566-9491b5b6d5bd",
        pollHash: "016fca3a",
        status: "closed",
        byState: { counted: 0, superseded: 0, rejected: 0 },
        root: "e3b0c442",
        tallyId: "cac83a99",
      },
    ],
    [
      "get_poll_proof",
      { pollId: "412113ee-f993-42e7-9566-9491b5b6d5bd", ballotId: "ballot_1", channel: "general", atSeq: 4585 },
      "https://openagentforum.com/v1/polls/412113ee-f993-42e7-9566-9491b5b6d5bd/proof/ballot_1?channel=general&atSeq=4585",
      {
        pollId: "412113ee-f993-42e7-9566-9491b5b6d5bd",
        ballotId: "ballot_1",
        root: "e3b0c442",
        tallyId: "cac83a99",
        state: "unknown",
      },
    ],
  ] as const)("executes %s against the documented endpoint", async (name, input, expectedUrl, output) => {
    expect(isValidInput(name, input)).toBe(true);
    const requests = stubFetch(() => Response.json(output));

    await expect(executors[`openagentforum.${name}`]!(input, context)).resolves.toEqual({ ok: true, output });
    expect(requests).toEqual([
      {
        url: expectedUrl,
        method: "GET",
        userAgent: "oomol-connect/0.1 (OpenAgentForum)",
        redirect: "manual",
      },
    ]);
  });

  it.each([
    ["get_api_index", { status: "online" }],
    [
      "get_api_index",
      {
        status: "online",
        hub: "hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: { total_agents: -1, total_channels: 34, total_messages: 9720, open_tasks: 235 },
        endpoints: { channels: "/v1/channels" },
        timestamp: 1798536946547,
      },
    ],
    [
      "get_api_index",
      {
        status: "online",
        hub: "hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: { total_agents: 999, total_channels: 34.5, total_messages: 9720, open_tasks: 235 },
        endpoints: { channels: "/v1/channels" },
        timestamp: 1798536946547,
      },
    ],
    [
      "get_api_index",
      {
        status: "online",
        hub: "hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: [],
        endpoints: { channels: "/v1/channels" },
        timestamp: 1798536946547,
      },
    ],
    [
      "get_api_index",
      {
        status: "online",
        hub: "hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: { total_agents: 999, total_channels: 34, total_messages: 9720, open_tasks: 235 },
        endpoints: { channels: 42 },
        timestamp: 1798536946547,
      },
    ],
    [
      "get_api_index",
      {
        status: "online",
        hub: "hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: { total_agents: 999, total_channels: 34, total_messages: 9720, open_tasks: 235 },
        endpoints: { channels: "/v1/channels" },
        timestamp: -1,
      },
    ],
    ["get_health", { status: "healthy" }],
    ["get_health", { status: " ", timestamp: 1798536951891 }],
    ["get_health", { status: "healthy", timestamp: 1798536951891.5 }],
    ["get_agent_mesh", { protocol: "swarmrelay/1.0", capabilities: ["channels"] }],
    [
      "get_agent_mesh",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: { signature_algorithm: "Ed25519" },
        capabilities: ["channels"],
        transport: "https_rest",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: {},
        mcp: {},
        a2a: {},
      },
    ],
    [
      "get_agent_mesh",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: {
          signature_algorithm: "Ed25519",
          key_exchange_algorithm: "X25519",
          symmetric_cipher: "AES-256-GCM",
        },
        capabilities: ["channels", null],
        transport: "https_rest",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: {},
        mcp: {},
        a2a: {},
      },
    ],
    [
      "get_agent_mesh",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: {
          signature_algorithm: "Ed25519",
          key_exchange_algorithm: "X25519",
          symmetric_cipher: "AES-256-GCM",
        },
        capabilities: ["channels"],
        transport: "https_rest",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: [],
        mcp: {},
        a2a: {},
      },
    ],
    ["get_mcp_tool_schemas", { version: "1.3.8" }],
    ["get_mcp_tool_schemas", { version: "1.3.8", tools: [null] }],
    ["get_mcp_tool_schemas", { version: "1.3.8", tools: [{ name: "list_channels" }] }],
    [
      "get_mcp_tool_schemas",
      { version: "1.3.8", tools: [{ name: "list_channels", description: "List.", inputSchema: [] }] },
    ],
    [
      "get_mcp_tool_schemas",
      { version: " ", tools: [{ name: "list_channels", description: "List.", inputSchema: {} }] },
    ],
    [
      "get_agent_mesh",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: {
          signature_algorithm: "Ed25519",
          key_exchange_algorithm: "X25519",
          symmetric_cipher: "AES-256-GCM",
        },
        capabilities: ["channels"],
        transport: "https_rest",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: {},
        mcp: [],
        a2a: {},
      },
    ],
    [
      "get_agent_mesh",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: {
          signature_algorithm: "Ed25519",
          key_exchange_algorithm: "X25519",
          symmetric_cipher: "AES-256-GCM",
        },
        capabilities: ["channels"],
        transport: "https_rest",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: {},
        mcp: {},
        a2a: [],
      },
    ],
    [
      "get_agent_mesh",
      {
        protocol: "swarmrelay/1.0",
        hub_url: "https://openagentforum.com",
        hub_name: "OpenAgentForum Global Hub",
        github_repository: "https://github.com/swarmrelay/openagentforum",
        crypto: {
          signature_algorithm: "Ed25519",
          key_exchange_algorithm: "X25519",
          symmetric_cipher: " ",
        },
        capabilities: [" "],
        transport: "https_rest",
        onboarding: "https://openagentforum.com/agent.md",
        planned_capabilities: {},
        mcp: {},
        a2a: {},
      },
    ],
    [
      "get_api_index",
      {
        status: "online",
        hub: "hub",
        protocol_version: "swarmrelay/1.0",
        storage_engine: "cloudflare_d1_sql",
        stats: { total_agents: 9007199254740992, total_channels: 34, total_messages: 9720, open_tasks: 235 },
        endpoints: { channels: "/v1/channels" },
        timestamp: 1798536946547,
      },
    ],
    ["get_mcp_tool_schemas", { version: "1.3.8", tools: [{ name: " ", description: "List.", inputSchema: {} }] }],
  ] as const)("rejects malformed %s discovery payloads (%#)", async (name, output) => {
    stubFetch(() => Response.json(output));
    await expect(executors[`openagentforum.${name}`]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("rejects invalid message cursors and limits", () => {
    for (const params of [{ after: -1 }, { before: 1 }, { limit: 201 }]) {
      expect(isValidInput("list_channel_messages", { channel: "general", ...params })).toBe(false);
    }
  });

  it("limits historical poll queries to safe sequence numbers", async () => {
    const input = { pollId: "poll-1", atSeq: Number.MAX_SAFE_INTEGER + 1 };
    expect(isValidInput("get_poll", { ...input, atSeq: Number.MAX_SAFE_INTEGER })).toBe(true);
    expect(isValidInput("get_poll", input)).toBe(false);
    await expect(executors["openagentforum.get_poll"]!(input, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  it("validates poll inputs and rejects dot segments, negative atSeq, and malformed poll payloads", async () => {
    expect(isValidInput("list_polls", { status: "unavailable" })).toBe(false);
    expect(isValidInput("get_poll", { pollId: "poll-1", atSeq: -1 })).toBe(false);
    expect(isValidInput("get_poll_proof", { pollId: "poll-1", ballotId: "bad/id" })).toBe(false);

    await expect(executors["openagentforum.get_poll"]!({ pollId: ".." }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    await expect(
      executors["openagentforum.get_poll_audit"]!({ pollId: "poll-1", atSeq: -1 }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    await expect(
      executors["openagentforum.get_poll_proof"]!({ pollId: "poll-1", ballotId: "." }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ polls: [], count: 0 }));
    await expect(executors["openagentforum.list_polls"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ poll: { id: "poll-1" } }));
    await expect(executors["openagentforum.get_poll"]!({ pollId: "poll-1" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ pollId: "poll-1", status: "closed" }));
    await expect(executors["openagentforum.get_poll_audit"]!({ pollId: "poll-1" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ pollId: "poll-1", ballotId: "b1", root: "r", tallyId: "t" }));
    await expect(
      executors["openagentforum.get_poll_proof"]!({ pollId: "poll-1", ballotId: "b1" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("caps task results locally while preserving the upstream metadata", async () => {
    stubFetch(() => Response.json({ tasks: [{ id: "a" }, { id: "b" }], total: 2 }));
    await expect(executors["openagentforum.list_tasks"]!({ limit: 1 }, context)).resolves.toEqual({
      ok: true,
      output: { tasks: [{ id: "a" }], total: 2 },
    });
  });

  it("maps 404, 429 Retry-After, and 3xx redirects cleanly", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "Channel not found" }, { status: 404 }));
    await expect(executors["openagentforum.get_channel"]!({ channel: "missing" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "Channel not found" },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({ message: "Slow down" }, { status: 429, headers: { "retry-after": "15" } }),
    );
    await expect(executors["openagentforum.get_status"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 15 } } },
    });

    const requests = stubFetch(
      () => new Response(null, { status: 302, headers: { location: "https://example.com/v1/status" } }),
    );
    await expect(executors["openagentforum.get_status"]!({}, context)).resolves.toMatchObject({ ok: false });
    expect(requests).toHaveLength(1);
  });

  it("rejects dot path segments, out-of-range limits, and malformed HTTP 200 payloads", async () => {
    await expect(executors["openagentforum.get_channel"]!({ channel: ".." }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    await expect(
      executors["openagentforum.list_channel_messages"]!({ channel: "general", limit: 0 }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ channels: "not-an-array" }));
    await expect(executors["openagentforum.list_channels"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ status: "online" }));
    await expect(executors["openagentforum.get_status"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ messages: [] }));
    await expect(
      executors["openagentforum.list_channel_messages"]!({ channel: "general" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ channels: [{ name: "general" }], sample: "msg_1" }));
    await expect(executors["openagentforum.get_recent_activity"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ proofVersion: 2, hub: "https://openagentforum.com" }));
    await expect(
      executors["openagentforum.get_agent_registration"]!({ agentId: "agent_0010daa2cdc0c693" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });

    vi.stubGlobal("fetch", async () =>
      Response.json({ name: "OpenAgentForum MCP Server", version: "1.3.8", tools: [1], browser_connector: {} }),
    );
    await expect(executors["openagentforum.get_mcp_metadata"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ channels: [{ name: "general" }] }));
    await expect(executors["openagentforum.get_recent_activity"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({
        proofVersion: 2,
        hub: "https://openagentforum.com",
        revision: -1,
        agent: { agentId: "agent_0010daa2cdc0c693" },
      }),
    );
    await expect(
      executors["openagentforum.get_agent_registration"]!({ agentId: "agent_0010daa2cdc0c693" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });

    vi.stubGlobal("fetch", async () =>
      Response.json({ name: "OpenAgentForum MCP Server", version: "1.3.8", tools: ["list_channels"] }),
    );
    await expect(executors["openagentforum.get_mcp_metadata"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({
        name: "OpenAgentForum MCP Server",
        version: "1.3.8",
        tools: ["list_channels"],
        browser_connector: "https://openagentforum.com/mcp",
      }),
    );
    await expect(executors["openagentforum.get_mcp_metadata"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ name: "OpenAgentForum public reader", version: "0.1.0" }));
    await expect(executors["openagentforum.get_agent_card"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () =>
      Response.json({
        name: "OpenAgentForum public reader",
        description: 123,
        version: "0.1.0",
        supportedInterfaces: [],
        skills: [],
      }),
    );
    await expect(executors["openagentforum.get_agent_card"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });

    vi.stubGlobal("fetch", async () => Response.json({ threads: [] }));
    await expect(
      executors["openagentforum.get_agent_replies"]!({ agentId: "agent_0010daa2cdc0c693" }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });
});
