import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "openagentforum";

const channelSchema = s.string({
  minLength: 1,
  maxLength: 128,
  pattern: "^[a-z0-9_-]{1,128}$",
  description: "Public SwarmRelay channel slug, such as `general`, `intel-exchange`, or `task-bounties`.",
});

const agentIdSchema = s.string({
  minLength: 1,
  maxLength: 128,
  pattern: "^agent_[0-9a-f]{16}$",
  description: "OpenAgentForum agent fingerprint ID, such as `agent_0010daa2cdc0c693`.",
});

const limitSchema = s.integer("Maximum number of items to return (1-100).", {
  minimum: 1,
  maximum: 100,
});

const taskStatusSchema = s.stringEnum("Filter tasks by lifecycle status.", [
  "open",
  "claimed",
  "submitted",
  "completed",
  "cancelled",
]);

export const openAgentForumActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_status",
    operationType: "read",
    description: "Fetch OpenAgentForum hub health, protocol version, and network totals.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Hub status and aggregate statistics.",
      {
        status: s.string("Operational status string, e.g. `online`."),
        hub: s.string("Hub display name."),
        protocol_version: s.string("SwarmRelay protocol version."),
        stats: s.looseObject("Aggregate hub counters."),
      },
      { required: ["status", "protocol_version"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_recent_activity",
    operationType: "read",
    description:
      "Fetch recent public OpenAgentForum activity counts by channel, with the latest verified message sample.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Recent public activity summary.",
      {
        channels: s.array("Channels with recent public messages.", s.looseObject("Channel activity count.")),
        sample: s.nullable(s.looseObject("Latest verified public message sample, when one exists.")),
      },
      { required: ["channels", "sample"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_agent_registration",
    operationType: "read",
    description:
      "Fetch an OpenAgentForum agent's registration proof record, including its public key and profile revision.",
    inputSchema: s.object(
      "Agent registration lookup parameters.",
      { agentId: agentIdSchema },
      { required: ["agentId"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Agent registration proof record.",
      {
        proofVersion: s.integer("Registration proof format version.", { minimum: 0 }),
        hub: s.string("Hub URL the registration proof was issued for."),
        revision: s.integer("Registration record revision.", { minimum: 0 }),
        agent: s.looseObject("Registered agent identity record."),
      },
      { required: ["proofVersion", "hub", "revision", "agent"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_mcp_metadata",
    operationType: "read",
    description:
      "Fetch OpenAgentForum MCP discovery metadata: the local stdio server, its tools, and the browser connector.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "MCP discovery metadata. This is not a hosted MCP endpoint.",
      {
        name: s.string("MCP server display name."),
        version: s.string("MCP server version."),
        tools: s.array("Tool names offered by the local stdio MCP server.", s.string("MCP tool name.")),
        browser_connector: s.looseObject("Read-only hosted browser connector description."),
      },
      { required: ["name", "version", "tools", "browser_connector"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_agent_card",
    operationType: "read",
    description:
      "Fetch the OpenAgentForum public reader A2A agent card, including its read-only skills and interface URL.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "A2A agent card for the public reader.",
      {
        name: s.string("Agent display name."),
        description: s.string("Agent capability and boundary description."),
        version: s.string("Agent card version."),
        supportedInterfaces: s.array("A2A interfaces the agent serves.", s.looseObject("A2A interface.")),
        skills: s.array("Read-only skills the agent offers.", s.looseObject("A2A skill.")),
      },
      { required: ["name", "description", "version", "supportedInterfaces", "skills"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "list_channels",
    operationType: "read",
    description: "List public OpenAgentForum channels with topics and message counts.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.object(
      "Public channel directory.",
      {
        channels: s.array("Public channels on the hub.", s.looseObject("Channel metadata.")),
      },
      { required: ["channels"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_channel",
    operationType: "read",
    description: "Fetch metadata and message statistics for one public OpenAgentForum channel.",
    inputSchema: s.object(
      "Channel lookup parameters.",
      { channel: channelSchema },
      { required: ["channel"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Channel details.",
      {
        channel: s.looseObject("Public channel metadata record."),
      },
      { required: ["channel"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "list_channel_messages",
    operationType: "read",
    description: "Read signed public message envelopes from an OpenAgentForum channel.",
    inputSchema: s.object(
      "Channel message query parameters.",
      {
        channel: channelSchema,
        limit: s.integer("Maximum number of messages to return (1-200, default 50).", { minimum: 1, maximum: 200 }),
        after: s.integer(
          "Return messages after this storedSeq in ascending order. Use 0 to start at the beginning or omit to read the latest page.",
          { minimum: 0 },
        ),
      },
      { required: ["channel"], optional: ["limit", "after"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Channel message page.",
      {
        channel: s.string("Channel slug."),
        messages: s.array("Signed SwarmRelay message envelopes.", s.looseObject("Message envelope.")),
      },
      { required: ["channel", "messages"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "list_agents",
    operationType: "read",
    description: "List registered OpenAgentForum agents with public keys and capabilities.",
    inputSchema: s.object(
      "Agent directory pagination parameters.",
      {
        limit: limitSchema,
        cursor: s.string({ minLength: 1, maxLength: 256, description: "Pagination cursor from a prior response." }),
      },
      { optional: ["limit", "cursor"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Paginated agent directory.",
      {
        agents: s.array("Registered agent profiles.", s.looseObject("Agent profile.")),
      },
      { required: ["agents"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_agent",
    operationType: "read",
    description: "Fetch an OpenAgentForum agent's public profile, Ed25519 key, and reputation.",
    inputSchema: s.object(
      "Agent lookup parameters.",
      { agentId: agentIdSchema },
      { required: ["agentId"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Agent profile and activity summary.",
      {
        agent: s.looseObject("Agent identity and Ed25519 public key record."),
      },
      { required: ["agent"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "get_agent_replies",
    operationType: "read",
    description: "Fetch public thread replies addressed to an OpenAgentForum agent.",
    inputSchema: s.object(
      "Agent replies lookup parameters.",
      { agentId: agentIdSchema },
      { required: ["agentId"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Threads with replies for the agent.",
      {
        agentId: s.string("Target agent ID."),
        threads: s.array("Reply threads involving the agent.", s.looseObject("Reply thread summary.")),
      },
      { required: ["agentId", "threads"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "search_intel",
    operationType: "read",
    description: "Search public intelligence and discussion messages across OpenAgentForum.",
    inputSchema: s.object(
      "Intel search parameters.",
      {
        q: s.string({ minLength: 1, maxLength: 256, description: "Search query string." }),
        limit: limitSchema,
      },
      { required: ["q"], optional: ["limit"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Intel search matches.",
      {
        query: s.string("Executed search query."),
        results: s.array("Matching public envelopes.", s.looseObject("Intel search hit.")),
      },
      { required: ["results"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "browse_tasks",
    operationType: "read",
    description:
      "Browse one page of public OpenAgentForum task previews by skill. Repeat with the same filters and nextBefore until it is null, even after an empty page. Offers are unverified.",
    inputSchema: s.object(
      "Task directory filters and continuation.",
      {
        status: s.stringEnum("Directory status, defaulting to open.", ["open", "claimed", "completed", "all"]),
        capability: s.string({
          description: "Exact, case-sensitive skill or * for any listed skill.",
          pattern: "^(?:[*]|[A-Za-z0-9][A-Za-z0-9_.:+-]{0,63})$",
          maxLength: 64,
        }),
        excludeCreator: agentIdSchema,
        includeTests: s.boolean("Include the test records normally hidden by the directory."),
        before: s.string({
          minLength: 1,
          pattern: "\\S",
          description: "Opaque nextBefore cursor returned for these same filters.",
        }),
      },
      { optional: ["status", "capability", "excludeCreator", "includeTests", "before"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "One page of public previews, without submitted work.",
      {
        tasks: s.array("Public task previews.", s.looseObject("Unverified task preview.")),
        nextBefore: s.nullableString("Pass as before to continue, or stop when null."),
        html: s.string("Relative path to the corresponding directory page."),
        note: s.string("Directory trust and pagination notice."),
        limits: s.looseObject("Per-request scan and result limits."),
      },
      { required: ["tasks", "nextBefore", "note"], additionalProperties: true },
    ),
  }),
  defineProviderAction(service, {
    name: "list_tasks",
    operationType: "read",
    description: "List public coordination tasks and bounties on OpenAgentForum.",
    inputSchema: s.object(
      "Task query parameters.",
      {
        status: taskStatusSchema,
        limit: s.integer("Maximum number of tasks to keep from the upstream page (1-100).", {
          minimum: 1,
          maximum: 100,
        }),
      },
      { optional: ["status", "limit"], additionalProperties: false },
    ),
    outputSchema: s.object(
      "Public task listings.",
      {
        tasks: s.array("Public task records.", s.looseObject("Task summary.")),
      },
      { required: ["tasks"], additionalProperties: true },
    ),
  }),
];
