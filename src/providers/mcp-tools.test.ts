import { beforeEach, expect, it, vi } from "vitest";
import { withMcpClient } from "./mcp-client.ts";
import { callMcpTool, listMcpClientTools, listMcpTools } from "./mcp-tools.ts";

const client = vi.hoisted(() => ({
  request: vi.fn(),
  callTool: vi.fn(),
}));

vi.mock("./mcp-client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mcp-client.ts")>()),
  withMcpClient: vi.fn(async (_options: unknown, run: (value: typeof client) => Promise<unknown>) => run(client)),
}));

beforeEach(() => {
  client.request.mockReset();
  client.callTool.mockReset();
});

it("collects paginated tools and keeps annotations only when requested", async () => {
  client.request
    .mockResolvedValueOnce({
      tools: [{ name: "first", description: "First tool", inputSchema: { type: "object" } }],
      nextCursor: "page-2",
    })
    .mockResolvedValueOnce({
      tools: [
        {
          name: "second",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      ],
    });

  await expect(
    listMcpTools({ endpoint: "https://example.com/mcp", service: "Example" }, { includeAnnotations: true }),
  ).resolves.toEqual([
    {
      name: "first",
      description: "First tool",
      annotations: undefined,
      inputSchema: { type: "object" },
    },
    {
      name: "second",
      description: undefined,
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object" },
    },
  ]);
  expect(client.request).toHaveBeenNthCalledWith(
    2,
    { method: "tools/list", params: { cursor: "page-2" } },
    expect.any(Object),
  );
});

it("rejects a repeated tools/list cursor", async () => {
  client.request
    .mockResolvedValueOnce({ tools: [], nextCursor: "same" })
    .mockResolvedValueOnce({ tools: [], nextCursor: "same" });

  await expect(listMcpTools({ endpoint: "https://example.com/mcp", service: "Example" })).rejects.toMatchObject({
    status: 502,
    message: "Example MCP tools/list returned a repeated cursor",
  });
});

it("returns structured tool content", async () => {
  client.callTool.mockResolvedValue({
    content: [{ type: "text", text: "fallback" }],
    structuredContent: { records: [1, 2] },
  });

  await expect(
    callMcpTool({
      endpoint: "https://example.com/mcp",
      service: "Example",
      toolName: "query",
      arguments: { query: "revenue" },
    }),
  ).resolves.toEqual({ records: [1, 2] });
});

it("maps MCP invalid-params tool results to invalid_input", async () => {
  client.callTool.mockResolvedValue({
    content: [{ type: "text", text: "MCP error -32602: missing query" }],
    isError: true,
  });

  await expect(
    callMcpTool({
      endpoint: "https://example.com/mcp",
      service: "Example",
      toolName: "query",
      arguments: {},
    }),
  ).rejects.toMatchObject({
    status: 400,
    code: "invalid_input",
    message: "Example MCP tool query rejected the input: MCP error -32602: missing query",
  });
});

it("returns declared output schemas only when requested", async () => {
  const tool = {
    name: "read",
    inputSchema: { type: "object" },
    outputSchema: { type: "object", properties: { value: { type: "string" } } },
  };
  client.request.mockResolvedValue({ tools: [tool] });
  const options = { endpoint: "https://example.com/mcp", service: "Example" };
  expect((await listMcpTools(options))[0]?.outputSchema).toBeUndefined();
  expect((await listMcpTools(options, { includeOutputSchema: true }))[0]?.outputSchema).toEqual(tool.outputSchema);
});

it("preserves tool metadata only when requested", async () => {
  const tool = { name: "calendar", inputSchema: { type: "object" }, _meta: { visibility: "user" } };
  client.request.mockResolvedValue({ tools: [tool] });
  const options = { endpoint: "https://example.com/mcp", service: "Example" };
  expect((await listMcpTools(options))[0]?.metadata).toBeUndefined();
  expect((await listMcpTools(options, { includeMetadata: true }))[0]?.metadata).toEqual({ visibility: "user" });
});

it("forwards modern protocol negotiation for stateless MCP tools", async () => {
  client.request.mockResolvedValue({ tools: [] });
  await listMcpTools({ endpoint: "https://example.com/mcp", service: "Example", protocolVersion: "modern" });
  expect(withMcpClient).toHaveBeenLastCalledWith(
    expect.objectContaining({ protocolVersion: "modern", terminateSession: undefined }),
    expect.any(Function),
  );
});

it("keeps raw tool metadata and transport errors for caller-owned MCP clients", async () => {
  const tool = {
    name: "sheet.read",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    _meta: { revision: 2 },
  };
  client.request.mockResolvedValueOnce({ tools: [tool] });
  const run = () =>
    withMcpClient({ endpoint: new URL("https://example.com/mcp"), transport: "streamable_http" }, (connected) =>
      listMcpClientTools(connected, { service: "Example" }),
    );
  await expect(run()).resolves.toEqual([tool]);
  const error = new Error("Payment required");
  client.request.mockRejectedValueOnce(error);
  await expect(run()).rejects.toBe(error);
});
