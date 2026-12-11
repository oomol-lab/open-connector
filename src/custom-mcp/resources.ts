import type { ConnectionService } from "../connection-service.ts";
import type { ActionPolicySnapshot } from "../core/action-policy.ts";
import type { ResolvedCredential } from "../core/types.ts";
import type { CustomMcpRecord } from "./definition.ts";
import type { ReadResourceResult, Resource, ResourceTemplateType } from "@modelcontextprotocol/client";

import { listMcpResourceTemplates, listMcpResources, readMcpResource } from "../providers/mcp-tools.ts";
import { mcpConnectionOptions } from "./runtime.ts";

const customMcpResourceOrigin = "oomol-connect://custom-mcp";

export interface CustomMcpResourceScope {
  records: readonly CustomMcpRecord[];
  connections: ConnectionService;
  policy: ActionPolicySnapshot;
  signal?: AbortSignal;
}

interface CustomMcpResourceTarget {
  record: CustomMcpRecord;
  connectionName: string;
  credential?: ResolvedCredential;
}

export class CustomMcpResourceAccessError extends Error {
  readonly code: "invalid_uri" | "not_found" | "forbidden";

  constructor(code: "invalid_uri" | "not_found" | "forbidden", message: string) {
    super(message);
    this.name = "CustomMcpResourceAccessError";
    this.code = code;
  }
}

/** List resources from every enabled custom MCP service the caller can access. */
export async function listCustomMcpResources(scope: CustomMcpResourceScope): Promise<Resource[]> {
  const resources: Resource[] = [];
  for (const target of await accessibleTargets(scope)) {
    try {
      const upstream = await listMcpResources(mcpConnectionOptions(target.record, target.credential, scope.signal));
      for (const resource of upstream) {
        resources.push({
          ...resource,
          uri: customMcpResourceUri(target.record.service, target.connectionName, resource.uri),
        });
      }
    } catch {
      // An upstream without the resources capability, or one that refuses the
      // connection, must not break aggregation for the other services.
    }
  }
  return resources;
}

/** List resource templates from every enabled custom MCP service the caller can access. */
export async function listCustomMcpResourceTemplates(scope: CustomMcpResourceScope): Promise<ResourceTemplateType[]> {
  const templates: ResourceTemplateType[] = [];
  for (const target of await accessibleTargets(scope)) {
    try {
      const upstream = await listMcpResourceTemplates(
        mcpConnectionOptions(target.record, target.credential, scope.signal),
      );
      for (const template of upstream) {
        templates.push({
          ...template,
          uriTemplate: customMcpResourceUri(target.record.service, target.connectionName, template.uriTemplate, true),
        });
      }
    } catch {
      // Omit services that do not advertise resource templates.
    }
  }
  return templates;
}

/** Forward one namespaced resource read to the upstream connection that owns it. */
export async function readCustomMcpResource(
  scope: CustomMcpResourceScope,
  namespacedUri: string,
): Promise<ReadResourceResult> {
  const parsed = parseCustomMcpResourceUri(namespacedUri);
  if (!parsed)
    throw new CustomMcpResourceAccessError("invalid_uri", `Invalid custom MCP resource URI: ${namespacedUri}`);
  const record = scope.records.find((candidate) => candidate.service === parsed.service);
  if (!record || !record.enabled || !serviceAccessible(scope, record))
    throw new CustomMcpResourceAccessError("not_found", `Unknown custom MCP resource: ${namespacedUri}`);
  const target = await resolveTarget(scope, record, parsed.connectionName);
  if (!target)
    throw new CustomMcpResourceAccessError("forbidden", `Custom MCP resource access denied: ${namespacedUri}`);
  return readMcpResource({
    ...mcpConnectionOptions(record, target.credential, scope.signal),
    uri: parsed.upstreamUri,
  });
}

/** Build the namespaced URI that routes a later read back to one upstream connection. */
function customMcpResourceUri(service: string, connectionName: string, upstreamUri: string, template = false): string {
  const encoded = template ? encodeUriTemplate(upstreamUri) : encodeURIComponent(upstreamUri);
  return `${customMcpResourceOrigin}/${encodeURIComponent(service)}/${encodeURIComponent(connectionName)}/${encoded}`;
}

function parseCustomMcpResourceUri(
  value: string,
): { service: string; connectionName: string; upstreamUri: string } | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "oomol-connect:" || url.hostname !== "custom-mcp") return undefined;
  const [service, connectionName, ...encoded] = url.pathname.split("/").slice(1);
  if (!service || !connectionName || encoded.length === 0) return undefined;
  try {
    return {
      service: decodeURIComponent(service),
      connectionName: decodeURIComponent(connectionName),
      upstreamUri: decodeURIComponent(encoded.join("/")),
    };
  } catch {
    return undefined;
  }
}

function serviceAccessible(scope: CustomMcpResourceScope, record: CustomMcpRecord): boolean {
  return record.actions.length === 0 || record.actions.some((action) => scope.policy.evaluate(action).allowed);
}

async function accessibleTargets(scope: CustomMcpResourceScope): Promise<CustomMcpResourceTarget[]> {
  const targets: CustomMcpResourceTarget[] = [];
  for (const record of scope.records) {
    if (!record.enabled || !serviceAccessible(scope, record)) continue;
    const connections = await scope.connections.listConnectionsByService(record.service, scope.policy.within);
    for (const connection of connections) {
      if (!scope.policy.evaluateConnection(connection).allowed) continue;
      const target = await resolveTarget(scope, record, connection.connectionName);
      if (target) targets.push(target);
    }
  }
  return targets;
}

async function resolveTarget(
  scope: CustomMcpResourceScope,
  record: CustomMcpRecord,
  connectionName: string,
): Promise<CustomMcpResourceTarget | undefined> {
  try {
    const resolved = await scope.connections.resolveConnection(
      record.service,
      connectionName,
      undefined,
      scope.policy.within,
    );
    if (resolved.source !== "local" || !resolved.summary) return undefined;
    if (!scope.policy.evaluateConnection(resolved.summary).allowed) return undefined;
    if (record.auth.type !== "none" && !resolved.credential) return undefined;
    return { record, connectionName: resolved.summary.connectionName, credential: resolved.credential };
  } catch {
    return undefined;
  }
}

/** Percent-encode the static parts of a URI template while keeping its variables intact. */
function encodeUriTemplate(template: string): string {
  let result = "";
  let cursor = 0;
  for (const match of template.matchAll(/\{[^}]*\}/g)) {
    const index = match.index ?? 0;
    result += encodeURIComponent(template.slice(cursor, index));
    result += match[0];
    cursor = index + match[0].length;
  }
  return result + encodeURIComponent(template.slice(cursor));
}
