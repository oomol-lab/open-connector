import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { callMcpTool } from "../mcp-tools.ts";
import { defineApiKeyProviderExecutors, mapProviderActionHandlers } from "../provider-executors.ts";
import { defineProviderProxy, readProviderProxyErrorMessage } from "../provider-proxy.ts";
import { ProviderRequestError, providerUserAgent, requiredResponseRecord } from "../provider-runtime.ts";
import { googleMapsMcpActions } from "./actions.ts";

const origin = "https://mapstools.googleapis.com";
const endpoint = `${origin}/mcp`;

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(
  "google_maps_mcp",
  mapProviderActionHandlers(
    "google_maps_mcp",
    googleMapsMcpActions,
    ({ name }) =>
      (input: Record<string, unknown>, context: ApiKeyProviderContext) => {
        validateOptions(name, input);
        return callTool(context.apiKey, name, input, context.fetcher, context.signal);
      },
  ),
  { skipDnsValidation: true },
);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const result = await callTool(
      input.apiKey,
      "resolve_names",
      { queries: [{ text: "Eiffel Tower, Paris, France" }] },
      fetcher,
      signal,
    );
    const first = Array.isArray(result.results) ? optionalRecord(result.results[0]) : undefined;
    if (optionalRecord(result.failedRequests)?.["0"] !== undefined || !first || Object.keys(first).length === 0) {
      throw new ProviderRequestError(
        502,
        "Google Maps MCP connection probe did not resolve the test place",
        undefined,
        "provider_error",
      );
    }
    return { metadata: { mcpEndpoint: endpoint } };
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "google_maps_mcp",
  baseUrl: origin,
  auth: { type: "api_key_header", name: "X-Goog-Api-Key" },
  defaultHeaders: { "accept": "application/json, text/event-stream", "user-agent": providerUserAgent },
  customizeRequest({ url }) {
    if (url.href !== endpoint)
      throw new ProviderRequestError(400, "Google Maps MCP proxy only supports /mcp without query parameters");
  },
  async readError(response) {
    return new ProviderRequestError(
      response.status,
      await readProviderProxyErrorMessage(response, "Google Maps MCP proxy request failed"),
      undefined,
      "provider_error",
    );
  },
  // Workers supports manual redirects; the MCP/proxy error path rejects the unfollowed 3xx.
  redirect: "manual",
  skipDnsValidation: true,
});

function validateOptions(name: string, args: Record<string, unknown>) {
  const walkingOrCycling = args.travelMode === "WALK" || args.travelMode === "BICYCLE";
  if (walkingOrCycling && args.routingPreference === "ROUTING_PREFERENCE_TRAFFIC_AWARE_OPTIMAL") {
    throw new ProviderRequestError(400, "Traffic-aware routing is unsupported for WALK and BICYCLE");
  }
  if (name === "search_along_route" && walkingOrCycling && !args.routeEndpoints) {
    throw new ProviderRequestError(400, "WALK and BICYCLE require routeEndpoints");
  }
  if (
    name === "compute_routes" &&
    args.travelMode === "TRANSIT" &&
    Array.isArray(args.intermediateWaypoints) &&
    args.intermediateWaypoints.length > 0
  ) {
    throw new ProviderRequestError(400, "TRANSIT does not support intermediateWaypoints");
  }
  if (name === "lookup_weather" && Array.isArray(args.capabilities) && args.capabilities.includes("WEATHER")) {
    const nestedUnits = optionalRecord(args.weatherOptions)?.unitsSystem;
    if (args.unitsSystem !== undefined && nestedUnits !== undefined && args.unitsSystem !== nestedUnits) {
      throw new ProviderRequestError(400, "Weather unit systems must agree");
    }
  }
}

async function callTool(
  apiKey: string,
  toolName: string,
  args: Record<string, unknown>,
  fetcher: typeof fetch,
  signal?: AbortSignal,
) {
  const result = await callMcpTool({
    endpoint,
    service: "Google Maps",
    headers: { "X-Goog-Api-Key": apiKey.trim() },
    toolName,
    arguments: args,
    fetcher,
    signal,
    terminateSession: true,
    // Workers supports manual redirects; the MCP/proxy error path rejects the unfollowed 3xx.
    redirect: "manual",
    maxResponseBytes: 16 * 1024 * 1024,
  });
  const body = requiredResponseRecord(result, "Google Maps MCP result");
  if (!Array.isArray(body.content)) return body;
  // Decode a single JSON text block and preserve structured upstream results.
  const block = body.content.length === 1 ? optionalRecord(body.content[0]) : undefined;
  const text = block?.type === "text" ? optionalString(block.text) : undefined;
  if (text === undefined)
    throw new ProviderRequestError(502, "Google Maps MCP returned an unsupported content response");
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new ProviderRequestError(502, "Google Maps MCP returned invalid JSON");
  }
  return requiredResponseRecord(decoded, "Google Maps MCP result");
}
