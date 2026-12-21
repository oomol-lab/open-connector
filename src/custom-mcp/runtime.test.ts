import type { CustomMcpRecord } from "./definition.ts";

import { expect, it } from "vitest";
import { mcpConnectionOptions } from "./runtime.ts";

function record(overrides: Partial<CustomMcpRecord> = {}): CustomMcpRecord {
  return {
    service: "inventory_mcp",
    displayName: "Inventory MCP",
    endpoint: "https://mcp.example.com/mcp",
    transport: "streamable_http",
    auth: { type: "none" },
    enabled: true,
    actions: [],
    revision: "revision",
    ...overrides,
  };
}

it("maps the stored protocol version into the connection options", () => {
  expect(mcpConnectionOptions(record()).protocolVersion).toBeUndefined();
  expect(mcpConnectionOptions(record({ protocolVersion: "modern" })).protocolVersion).toBe("modern");
  expect(mcpConnectionOptions(record({ protocolVersion: "legacy" })).protocolVersion).toBe("legacy");
});
