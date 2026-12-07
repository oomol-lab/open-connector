import type {
  CredentialProfileInput,
  CredentialValidationResult,
  CredentialValidatorOptions,
} from "../../core/types.ts";
import type { McpClientToolResult } from "../mcp-tools.ts";
import type {
  BearerProviderContext,
  ProviderActionHandlers,
  ProviderActionSources,
  ProviderRuntimeHandler,
} from "../provider-executors.ts";
import type { ProviderTransitFile } from "../provider-files.ts";

import {
  base64Bytes,
  looseArray,
  recordOrEmpty,
  optionalInteger,
  optionalRecord,
  optionalString,
} from "../../core/cast.ts";
import { readLimrunIdentity } from "../limrun/runtime.ts";
import { listMcpTools, withMcpToolClient } from "../mcp-tools.ts";
import { mapProviderActionSources } from "../provider-executors.ts";
import {
  createProviderTimeout,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
} from "../provider-runtime.ts";
import { limrunMcpEndpoint } from "./endpoints.ts";

const service = "limrun_mcp";

/** Screenshots arrive inline, and an Android frame alone is close to a megabyte of base64. */
const maxResponseBytes = 32 * 1024 * 1024;

/** Action lists carry their own waits and uploads, so device tools get more than the shared budget. */
const deviceToolTimeoutMs = 120_000;

/** Creating blocks until the device is ready, including app installs and tunnel attachment. */
const provisioningToolTimeoutMs = 300_000;

/** Default the server applies to a shell command when the caller sets no timeout. */
const defaultCommandTimeoutSeconds = 300;

/** Headroom for the server to stop a command and report it before the request itself gives up. */
const commandTimeoutMarginSeconds = 30;

const provisioningTools = new Set([
  "create-ios-simulator",
  "create-android-emulator",
  "create-macos-instance",
  "install-app",
]);

const shellCommandTool = "macos-run";

/** The Limrun MCP tool behind each action; the two share names apart from the separator. */
const limrunMcpToolsByAction: ProviderActionSources<typeof service, string> = {
  create_ios_simulator: "create-ios-simulator",
  create_android_emulator: "create-android-emulator",
  create_macos_instance: "create-macos-instance",
  list_instances: "list-instances",
  get_instance_status: "get-instance-status",
  delete_instance: "delete-instance",
  list_apps: "list-apps",
  install_app: "install-app",
  stream_device: "stream-device",
  ios_screenshot_and_element_tree: "ios-screenshot-and-element-tree",
  ios_use: "ios-use",
  ios_open_url: "ios-open-url",
  ios_app: "ios-app",
  ios_logs: "ios-logs",
  android_screenshot_and_element_tree: "android-screenshot-and-element-tree",
  android_use: "android-use",
  android_open_url: "android-open-url",
  macos_screenshot: "macos-screenshot",
  macos_use: "macos-use",
  macos_run: "macos-run",
  macos_open_url: "macos-open-url",
  macos_app: "macos-app",
  macos_logs: "macos-logs",
  get_agent_skill: "get-agent-skill",
};

interface LimrunMcpImage {
  mimeType: string;
  /** Where the image was stored, when transit file storage is enabled. */
  file: ProviderTransitFile | null;
  /** The image as base64, only when there is no transit file storage to hold it. */
  data: string | null;
}

export const limrunMcpActionHandlers: ProviderActionHandlers<
  typeof service,
  ProviderRuntimeHandler<BearerProviderContext>
> = mapProviderActionSources(
  service,
  limrunMcpToolsByAction,
  (_name, toolName) => (input, context) => callLimrunMcpTool(context, toolName, input),
);

/**
 * Validate a bearer credential by listing tools, which creates nothing and bills nothing.
 */
export async function validateLimrunMcpCredential(
  accessToken: string,
  scope: unknown,
  options: CredentialValidatorOptions,
): Promise<CredentialValidationResult> {
  const context = { accessToken, fetcher: options.fetcher, signal: options.signal };
  const tools = await listMcpTools(connection(context)).catch((error: unknown) => {
    // A rejected credential while connecting is a form error, not a reconnect prompt.
    if (error instanceof ProviderRequestError && (error.status === 401 || error.status === 403)) {
      throw new ProviderRequestError(400, "Limrun MCP rejected the credential");
    }
    throw error;
  });
  const expected = new Set(Object.values(limrunMcpToolsByAction));
  if (!tools.some((tool) => expected.has(tool.name))) {
    throw providerResponseError("Limrun MCP did not advertise any of the tools this connector calls");
  }
  return {
    profile: await readLimrunMcpProfile(context),
    grantedScopes: optionalString(scope)?.split(" "),
    metadata: { mcpEndpoint: limrunMcpEndpoint, discoveredToolCount: tools.length },
  };
}

/**
 * Name the organization behind the credential. An API key can read its identity from the
 * control plane. An OAuth grant is limited to the MCP surface and exposes no stable identity,
 * so it reports none and the connection keeps the profile it already has.
 */
async function readLimrunMcpProfile(context: BearerProviderContext): Promise<CredentialProfileInput | undefined> {
  try {
    const identity = await readLimrunIdentity({ ...context, apiKey: context.accessToken }, "validate");
    const organization = optionalRecord(identity.organization);
    const organizationId = optionalString(organization?.id);
    if (!organizationId) return undefined;
    return { accountId: organizationId, displayName: optionalString(organization?.displayName) ?? "Limrun MCP" };
  } catch (error) {
    if (error instanceof ProviderRequestError) return undefined;
    throw error;
  }
}

async function callLimrunMcpTool(
  context: BearerProviderContext,
  toolName: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const timeoutMs = toolTimeoutMs(toolName, input);
  const result = await withMcpToolClient(connection(context), async (client) => {
    const timeout = createProviderTimeout(context.signal, timeoutMs);
    try {
      return await client.callTool(
        { name: toolName, arguments: input },
        { signal: timeout.signal, timeout: timeoutMs },
      );
    } finally {
      timeout.cleanup();
    }
  });
  return readLimrunMcpToolResult(toolName, result, context);
}

function connection(context: BearerProviderContext) {
  return {
    endpoint: limrunMcpEndpoint,
    service: "Limrun",
    fetcher: context.fetcher,
    signal: context.signal,
    headers: { authorization: `Bearer ${context.accessToken}` },
    maxResponseBytes,
  };
}

function toolTimeoutMs(toolName: string, input: Record<string, unknown>): number {
  if (toolName === shellCommandTool) {
    const seconds = optionalInteger(input.timeoutSeconds) ?? defaultCommandTimeoutSeconds;
    return (seconds + commandTimeoutMarginSeconds) * 1000;
  }
  if (provisioningTools.has(toolName)) return provisioningToolTimeoutMs;
  const timeoutMs =
    deviceToolTimeoutMs +
    looseArray(input.actions).reduce<number>((total, value) => {
      const action = recordOrEmpty(value);
      return total + (action.kind === "wait" ? (optionalInteger(action.duration) ?? 0) : 0);
    }, 0);
  if (timeoutMs > 2_147_483_647)
    throw providerInputError("The combined wait duration exceeds the transport timer limit.");
  return timeoutMs;
}

async function readLimrunMcpToolResult(
  toolName: string,
  result: McpClientToolResult,
  context: BearerProviderContext,
): Promise<unknown> {
  if (!("content" in result)) throw providerResponseError(`Limrun MCP tool ${toolName} returned no content`);
  const text = result.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n");

  if (toolName === shellCommandTool) {
    // A command that exits non-zero is a result to report, not a failed call: the tool marks it
    // as an error but still carries the exit code and both output streams.
    const exitCode = /^Exit code: (-?\d+)/u.exec(text)?.[1];
    if (exitCode !== undefined) return { exitCode: Number(exitCode), succeeded: !result.isError, output: text };
  }
  if (result.isError) {
    const message = text.slice(0, 500) || "empty error content";
    // The server validates arguments itself and reports a mismatch as a tool error.
    if (message.startsWith("Input validation error")) throw providerInputError(message);
    throw providerResponseError(`Limrun MCP tool ${toolName} failed: ${message}`);
  }
  // Lifecycle tools answer with typed data; device tools answer with text and screenshots.
  if (result.structuredContent !== undefined) return result.structuredContent;

  const images: LimrunMcpImage[] = [];
  for (const item of result.content) {
    if (item.type === "image") {
      const name = `limrun-${toolName}-${images.length + 1}`;
      images.push(await storeLimrunMcpImage(name, item.data, item.mimeType, context));
    }
  }
  return { text, images };
}

async function storeLimrunMcpImage(
  name: string,
  data: string,
  mimeType: string,
  context: BearerProviderContext,
): Promise<LimrunMcpImage> {
  if (!context.transitFiles) return { mimeType, file: null, data };
  const bytes = base64Bytes(data, `${name} image`, providerResponseError);
  if (bytes.byteLength > context.transitFiles.maxBytes) {
    throw new ProviderRequestError(413, "A Limrun screenshot exceeds the local transit file size limit.");
  }
  const extension = mimeType === "image/png" ? "png" : "jpg";
  const stored = await context.transitFiles.create(new File([bytes], `${name}.${extension}`, { type: mimeType }));
  return {
    mimeType,
    file: {
      fileId: stored.fileId,
      downloadUrl: stored.downloadUrl,
      sizeBytes: stored.sizeBytes,
      name: stored.name,
      mimeType: stored.mimeType,
    },
    data: null,
  };
}
