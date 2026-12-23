import type { CustomMcpRegistration, CustomMcpUpdate } from "../../custom-mcp/definition.ts";

import { z } from "zod";

interface SyncCustomMcpInput {
  connectionId?: string;
}

const header = z.object({
  name: z
    .string()
    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)
    .max(128),
  prefix: z.string().max(128).default(""),
});
const client = z.object({ clientId: z.string().trim().min(1), clientSecret: z.string().optional() });
const manualOAuth = z.object({
  authorizationUrl: z.string().url(),
  tokenUrl: z.string().url(),
  issuer: z.string().url(),
  scopes: z.array(z.string()).default([]),
  tokenEndpointAuthMethod: z.enum(["none", "client_secret_post", "client_secret_basic"]).default("none"),
  // Appended to the authorization request as given: values are URL-encoded, and the standard
  // parameters set after this map (client_id, redirect_uri, response_type, state, scope, PKCE)
  // cannot be displaced by it, while "resource" - set just before - can be overridden, which is
  // acceptable because registration is operator-level configuration. A known-keys allowlist was
  // deliberately rejected: it would break legitimate provider parameters such as login_hint.
  authorizationParams: z.record(z.string(), z.string()).optional(),
});
export const customMcpCreateInput: z.ZodType<CustomMcpRegistration> = z.object({
  service: z.string().trim().min(1).max(100).optional(),
  displayName: z.string().trim().min(1).max(100),
  endpoint: z.string().url().max(2048),
  transport: z.enum(["streamable_http", "sse"]).default("streamable_http"),
  protocolVersion: z.enum(["legacy", "modern"]).optional(),
  auth: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("headers"), headers: z.array(header).min(1).max(20) }),
    z.object({ type: z.literal("oauth2"), client: client.optional(), manual: manualOAuth.optional() }),
  ]),
});
export const customMcpUpdateInput: z.ZodType<CustomMcpUpdate> = z.object({
  displayName: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  protocolVersion: z.enum(["legacy", "modern"]).optional(),
});
export const customMcpSyncInput: z.ZodType<SyncCustomMcpInput> = z.object({ connectionId: z.string().optional() });
