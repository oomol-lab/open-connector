import type { TransitFileWriter } from "../../core/types.ts";

import { describe, expect, it } from "vitest";
import { limrunMcpActionHandlers, validateLimrunMcpCredential } from "./runtime.ts";

interface RpcRequest {
  id?: string | number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

interface FixtureOptions {
  /** Result of the tool call, as the MCP server would return it. */
  toolResult?: Record<string, unknown>;
  /** HTTP status the MCP server answers every request with, to simulate a rejected credential. */
  mcpStatus?: number;
  /** Response of the control-plane identity endpoint. */
  identity?: Response;
}

const accessToken = "lim_test_key";
const instanceId = "ios_test_01";
const pngBase64 = Buffer.from("not-really-a-png").toString("base64");

/** A minimal Limrun MCP server plus the control-plane identity endpoint, behind one fetch. */
function fixture(options: FixtureOptions = {}) {
  const calls: RpcRequest[] = [];
  const authorizations: Array<string | null> = [];
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url) === "https://api.limrun.com/v1/whoami") {
      return options.identity ?? Response.json({ message: "unauthenticated" }, { status: 403 });
    }
    if (options.mcpStatus) return Response.json({ error: "invalid_token" }, { status: options.mcpStatus });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (init?.method === "GET") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init?.body)) as RpcRequest;
    calls.push(request);
    authorizations.push(new Headers(init?.headers).get("authorization"));
    if (request.id === undefined) return new Response(null, { status: 202 });
    let result: Record<string, unknown>;
    switch (request.method) {
      case "initialize":
        result = {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "Limrun", version: "0.4.0" },
        };
        break;
      case "tools/list":
        result = { tools: [{ name: "list-instances", inputSchema: { type: "object" } }] };
        break;
      case "tools/call":
        result = options.toolResult ?? { content: [{ type: "text", text: "ok" }] };
        break;
      default:
        throw new Error(`Unexpected method ${request.method}`);
    }
    return Response.json({ jsonrpc: "2.0", id: request.id, result });
  };
  const toolCall = (): RpcRequest | undefined => calls.find((call) => call.method === "tools/call");
  return { fetcher, toolCall, authorizations };
}

function memoryTransitFiles(): { store: TransitFileWriter; files: File[] } {
  const files: File[] = [];
  const store: TransitFileWriter = {
    maxBytes: 1024 * 1024,
    async create(file) {
      files.push(file);
      return {
        fileId: `tf_${files.length}`,
        downloadUrl: `https://files.example/tf_${files.length}`,
        sizeBytes: file.size,
        name: file.name,
        mimeType: file.type,
      };
    },
    async read() {
      throw new Error("not used");
    },
    async delete() {
      return true;
    },
  };
  return { store, files };
}

describe("tool results", () => {
  it("calls the hyphenated tool with the bearer credential and returns structured data as is", async () => {
    const { fetcher, toolCall, authorizations } = fixture({
      toolResult: { structuredContent: { instanceId }, content: [{ type: "text", text: "ready" }] },
    });
    const output = await limrunMcpActionHandlers.create_ios_simulator(
      { inactivityTimeout: "3m" },
      { accessToken, fetcher },
    );
    expect(output).toEqual({ instanceId });
    expect(toolCall()?.params).toMatchObject({ name: "create-ios-simulator", arguments: { inactivityTimeout: "3m" } });
    expect(authorizations.every((value) => value === `Bearer ${accessToken}`)).toBe(true);
  });

  it("stores a screenshot in transit files and returns its reference", async () => {
    const { fetcher } = fixture({
      toolResult: {
        content: [
          { type: "text", text: "<hierarchy />" },
          { type: "image", mimeType: "image/png", data: pngBase64 },
        ],
      },
    });
    const { store, files } = memoryTransitFiles();
    const output = await limrunMcpActionHandlers.android_screenshot_and_element_tree(
      { instanceId },
      { accessToken, fetcher, transitFiles: store },
    );
    expect(output).toEqual({
      text: "<hierarchy />",
      images: [
        {
          mimeType: "image/png",
          file: {
            fileId: "tf_1",
            downloadUrl: "https://files.example/tf_1",
            sizeBytes: files[0]!.size,
            name: "limrun-android-screenshot-and-element-tree-1.png",
            mimeType: "image/png",
          },
          data: null,
        },
      ],
    });
    expect(Buffer.from(await files[0]!.arrayBuffer()).toString()).toBe("not-really-a-png");
  });

  it("returns a screenshot inline when there is no transit file storage", async () => {
    const { fetcher } = fixture({
      toolResult: { content: [{ type: "image", mimeType: "image/jpeg", data: pngBase64 }] },
    });
    const output = await limrunMcpActionHandlers.macos_screenshot({ instanceId }, { accessToken, fetcher });
    expect(output).toEqual({ text: "", images: [{ mimeType: "image/jpeg", file: null, data: pngBase64 }] });
  });

  it("reports a failed shell command as a result with its exit code", async () => {
    const text = "Exit code: 3 (FAILED)\n\nstdout:\nout\n\nstderr:\nerr";
    const { fetcher } = fixture({ toolResult: { isError: true, content: [{ type: "text", text }] } });
    const output = await limrunMcpActionHandlers.macos_run({ instanceId, command: "exit 3" }, { accessToken, fetcher });
    expect(output).toEqual({ exitCode: 3, succeeded: false, output: text });
  });

  it("maps the server's argument validation to an input error", async () => {
    const { fetcher } = fixture({
      toolResult: {
        isError: true,
        content: [{ type: "text", text: "Input validation error: Invalid arguments for tool ios-use" }],
      },
    });
    await expect(
      limrunMcpActionHandlers.ios_use({ instanceId, actions: [{ kind: "tap" }] }, { accessToken, fetcher }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("maps any other tool failure, including a shell tool failure without an exit code, to a provider error", async () => {
    const { fetcher } = fixture({
      toolResult: { isError: true, content: [{ type: "text", text: "Instance ios_test_01 is terminated." }] },
    });
    await expect(
      limrunMcpActionHandlers.macos_run({ instanceId, command: "ls" }, { accessToken, fetcher }),
    ).rejects.toMatchObject({
      status: 502,
      message: "Limrun MCP tool macos-run failed: Instance ios_test_01 is terminated.",
    });
  });
});

describe("credential validation", () => {
  it("names the organization when the credential can read its identity", async () => {
    const { fetcher } = fixture({
      identity: Response.json({ organization: { id: "org_test", displayName: "Test Org" } }),
    });
    const result = await validateLimrunMcpCredential(accessToken, undefined, { fetcher });
    expect(result.profile).toEqual({ accountId: "org_test", displayName: "Test Org" });
    expect(result.metadata).toMatchObject({ discoveredToolCount: 1 });
  });

  it("reports no profile for a grant limited to the MCP surface, so a reconnect keeps the stored one", async () => {
    const { fetcher } = fixture();
    const result = await validateLimrunMcpCredential("oauth-access-token", "mcp", { fetcher });
    expect(result.profile).toBeUndefined();
    expect(result.grantedScopes).toEqual(["mcp"]);
  });

  it("reports a rejected credential as a form error", async () => {
    const { fetcher } = fixture({ mcpStatus: 401 });
    await expect(validateLimrunMcpCredential(accessToken, undefined, { fetcher })).rejects.toMatchObject({
      status: 400,
    });
  });
});
