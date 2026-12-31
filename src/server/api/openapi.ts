import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { z } from "zod";
import { jsonSchema } from "../../core/json-schema.ts";
import { scopePattern } from "../../core/scope.ts";
import { triggerOperationSchema } from "../../triggers/request.ts";
import {
  actionInputMaxDepth,
  idempotencyKeyMaxBytes,
  idempotencyRetentionHours,
} from "../actions/action-idempotency.ts";
import { maxRedactInputPaths } from "../actions/run-log-summary.ts";
import { gitRepositoryPattern } from "../git/smart-http.ts";
import {
  oauthConnectionInput,
  apiKeyConnectionInput,
  customConnectionInput,
  consoleOAuthConnectionInput,
} from "./connection-input.ts";
import { customMcpCreateInput, customMcpUpdateInput, customMcpSyncInput } from "./custom-mcp-input.ts";
import { policyRequestMaxBytes, policyRuleListMaxItems, policyRuleMaxBytes } from "./policy-input.ts";

const scopeSchema = { type: "string", pattern: scopePattern.source, not: { enum: [".", ".."] } } as const;

/**
 * Minimal OpenAPI document shape returned by the local runtime.
 */
export type OpenApiDocument = {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
  };
  tags: Array<{
    name: string;
    description: string;
  }>;
  paths: Record<string, unknown>;
  components: {
    securitySchemes: Record<string, { type: "http"; scheme: "bearer"; description: string }>;
    schemas: Record<string, JsonSchema>;
  };
};

/**
 * Controls how much provider action detail is embedded in the OpenAPI document.
 */
export interface OpenApiDocumentOptions {
  action?: ActionDefinition;
}

const errorPayloadSchema = jsonSchema.object(
  {
    code: jsonSchema.string({ description: "Stable machine-readable error code." }),
    message: jsonSchema.string({ description: "Human-readable error message." }),
    reason: jsonSchema.optional(
      jsonSchema.string({ description: "SaaS- or provider-specific failure reason, when one is available." }),
    ),
    details: {},
  },
  {
    required: ["code", "message"],
    description: "Error payload.",
  },
);

const errorResponseSchema = jsonSchema.object(
  {
    error: errorPayloadSchema,
  },
  {
    required: ["error"],
    description: "Standard error response.",
  },
);

const actionResultMetaSchema = jsonSchema.object(
  {
    executionId: jsonSchema.string({ description: "Local action execution identifier." }),
    remoteExecutionId: jsonSchema.string({
      description: "SaaS execution identifier when available; distinct from the local executionId.",
    }),
    actionId: jsonSchema.string({ description: "Executed action identifier." }),
    auditPersisted: jsonSchema.boolean({ description: "Whether the run audit record was stored." }),
  },
  {
    required: ["executionId", "actionId", "auditPersisted"],
    description: "Action execution metadata.",
  },
);

const actionFailureMetaSchema = jsonSchema.object(
  {
    executionId: jsonSchema.string({ description: "Execution identifier when action execution began." }),
    remoteExecutionId: jsonSchema.string({
      description: "SaaS execution identifier when the remote failure supplies one.",
    }),
    actionId: jsonSchema.string({ description: "Requested action identifier." }),
    auditPersisted: jsonSchema.boolean({ description: "Whether the run audit record was stored." }),
  },
  {
    required: ["actionId"],
    description: "Action failure metadata. Execution fields are omitted when execution did not begin.",
  },
);

const oauthClientConfigRequestSchema = jsonSchema.object(
  {
    clientId: jsonSchema.string({ description: "OAuth app client id." }),
    clientRef: jsonSchema.string({
      description:
        "Reuse a compatible client from clientOptions. The client ID must match. Only a bound service can rotate its secret.",
    }),
    clientName: jsonSchema.string({
      description: "Create a new reusable Google client. Mutually exclusive with clientRef.",
    }),
    clientSecret: jsonSchema.string({
      description:
        "OAuth app client secret. When updating the default app with the same clientId, omission preserves the stored secret. Required for a new confidential client.",
    }),
    requestedScopes: jsonSchema.array(jsonSchema.string(), {
      description:
        "OAuth request scopes replacing defaults. Omit for defaults; an empty list requests only required scopes. Unknown scopes are passed to the provider.",
    }),
    redirectUri: jsonSchema.string({
      description:
        "Absolute redirect URI registered with the provider instead of the runtime callback, such as a native app's custom scheme. Must not carry user info or a fragment; javascript, vbscript, data, file, blob, and about schemes are rejected. Omit or send an empty string to use the runtime callback.",
    }),
    extra: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Additional OAuth client config values keyed by provider-declared field ids.",
    },
    secretExtra: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Sensitive OAuth client config values keyed by provider-declared field ids.",
    },
  },
  {
    required: ["clientId"],
    description: "User-provided OAuth app client configuration.",
  },
);

const saasExecutionDescription =
  "SaaS connections execute remotely after local policy and input validation, using the selected account without local credentials or fallback. SaaS execution POSTs have a 300-second budget and a 64 MiB decoded JSON envelope limit. Responses retain the local executionId and add remoteExecutionId when available. Cancellation or a failed response does not guarantee that remote side effects were undone. ";

const actionIdempotencyDescription =
  `Requests with the same Idempotency-Key, action, input, effective connection, and stored runtime token identity replay the original HTTP status and body of completed successes and failures during the ${idempotencyRetentionHours}-hour replay window. ` +
  "Requests that are still in progress, or whose outcome is uncertain, are not automatically dispatched again. " +
  "Duplicate suppression does not guarantee exactly-once execution by the provider.";

const actionIdParameter = {
  name: "actionId",
  in: "path",
  required: true,
  schema: jsonSchema.string({ description: "Action id, usually <service>.<name>." }),
};

const namedConnectionDescription =
  "Named connection. Same fact as MCP connectionName; HTTP alias, connectionName, and x-oo-connector-alias are equivalent. Defaults to default.";

const namedConnectionParameters = [
  {
    name: "x-oo-connector-app-id",
    in: "header",
    required: false,
    schema: jsonSchema.string(),
    description:
      "Stable connection ID. If an alias is also supplied it must identify the same connection. Unknown IDs never select the default account.",
  },
  {
    name: "x-oo-connector-alias",
    in: "header",
    required: false,
    schema: jsonSchema.string(),
    description: namedConnectionDescription,
  },
  {
    name: "connectionName",
    in: "query",
    required: false,
    schema: jsonSchema.string(),
    description: namedConnectionDescription,
  },
  {
    name: "alias",
    in: "query",
    required: false,
    schema: jsonSchema.string(),
    description: namedConnectionDescription,
  },
];

const catalogLocaleParameters = [
  queryParameter(
    "locale",
    "Display language: en or zh-CN. Overrides Accept-Language; unsupported locales use English. Missing translations fall back per field. IDs, schemas and authentication contracts do not change.",
  ),
  {
    name: "Accept-Language",
    in: "header",
    required: false,
    schema: { type: "string" },
    description:
      "Weighted language preferences used only when locale is absent. The selected language is returned in Content-Language.",
  },
];

const redactInputPathsProperty = jsonSchema.array(jsonSchema.string(), {
  maxItems: maxRedactInputPaths,
  description: `Optional JSON Pointers (RFC 6901) into input whose values the run log must hide, such as /sensitiveData/x_login. The run log stores [redacted] at each listed path whatever the key is called, hides all of an object or array a path points at, and replaces any logged output string that contains a string found there. A path that points at nothing is ignored. The action receives input unchanged and never sees this list, and the list is not part of the Idempotency-Key request identity. A value that is not an array of at most ${maxRedactInputPaths} JSON Pointer strings returns 400 invalid_input before the action runs.`,
});

const namedConnectionProperties = {
  connectionName: jsonSchema.string({ description: namedConnectionDescription }),
  alias: jsonSchema.string({ description: namedConnectionDescription }),
};

const idempotencyKeyParameter = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  schema: { type: "string", minLength: 1 },
  description: `Optional runtime-wide key for deduplicating retries of the same action request. Leading and trailing whitespace is trimmed; the remaining value must be non-empty and must not exceed ${idempotencyKeyMaxBytes} UTF-8 bytes. Reuse a key only for retries with the same action, input, effective connection, and stored runtime token. When this header is present, the action input must not exceed an object/array nesting depth of ${actionInputMaxDepth} levels.`,
};

const idempotencyConflictDescription =
  "For idempotency, idempotency_request_in_progress means the original request is still running or its outcome is uncertain, while idempotency_key_conflict means the key was reused for a different action, input, effective connection, or stored runtime token. Other runtime conflicts may return their own error code with the same status.";

const notionConnectionSchema = jsonSchema.optional(
  jsonSchema.object(
    {
      duplicatedTemplateId: jsonSchema.string({
        description: "Page ID duplicated during Notion OAuth authorization. Preserved during token refresh.",
      }),
    },
    {
      description: "Present only for Notion OAuth connections with a duplicated template ID.",
      additionalProperties: false,
    },
  ),
);

const runtimeConnectionProperties: Record<string, JsonSchema> = {
  notion: notionConnectionSchema,
  id: jsonSchema.string({ description: "Stable local connection identifier." }),
  providerAccountId: jsonSchema.string({
    description: "Provider account identity from the stored credential profile.",
  }),
  service: jsonSchema.string({ description: "Provider service identifier." }),
  scope: jsonSchema.optional(
    jsonSchema.string({
      description: "Opaque isolation scope the connection was stored with. Absent for an unscoped connection.",
    }),
  ),
  status: { type: "string", enum: ["active", "disconnected"] },
  alias: jsonSchema.string({ description: namedConnectionDescription }),
  authType: jsonSchema.string({ description: "Connection authentication type." }),
  displayName: jsonSchema.string({ description: "Human-readable account label." }),
  accountLabel: jsonSchema.string({
    description: "Same value as displayName. Kept for existing /v1 clients.",
  }),
  isDefault: jsonSchema.boolean({
    description: "Whether this is the default connection. Same fact as MCP default.",
  }),
  scopes: jsonSchema.array(jsonSchema.string(), {
    description: "Granted scopes. Same fact as MCP profile.grantedScopes.",
  }),
  marketplace: jsonSchema.object(
    {
      id: jsonSchema.string({ description: "Marketplace identifier." }),
      pricing: { type: "string", enum: ["free", "metered"] },
    },
    { required: ["id", "pricing"], description: "Marketplace source for a virtual connection." },
  ),
};

/**
 * Build OpenAPI docs from the generated catalog.
 *
 * The action catalog remains the source of truth for provider-specific input
 * and output schemas. The default document stays compact and exposes one
 * generic run creation route. Pass `action` to embed one concrete action schema for
 * tool importers that need a small strongly typed OpenAPI document.
 */
export function createOpenApiDocument(options: OpenApiDocumentOptions = {}): OpenApiDocument {
  const concreteAction = options.action;
  const runPath = createRunPath();
  if (concreteAction) {
    runPath.post = createConcreteRunOperation(concreteAction);
  }

  const paths: Record<string, unknown> = {
    "/health": getOperation(
      "System",
      "Unauthenticated process health check.",
      jsonSchema.object({ ok: jsonSchema.boolean() }, { required: ["ok"], description: "Process health payload." }),
    ),
    "/v1/health": runtimeGetOperation("System", "Runtime health check.", {
      data: jsonSchema.object(
        {
          ok: jsonSchema.boolean(),
          runtime: jsonSchema.string({ description: "Runtime identifier." }),
        },
        { required: ["ok", "runtime"], description: "Runtime health payload." },
      ),
    }),
    "/api/auth/session": getOperation("System", "Read local admin auth session state.", {
      $ref: "#/components/schemas/LocalAuthSession",
    }),
    "/api/auth/logout": {
      post: {
        tags: ["System"],
        summary: "Clear the local admin auth cookie.",
        responses: {
          200: jsonResponse(
            jsonSchema.object(
              { ok: jsonSchema.boolean() },
              { required: ["ok"], description: "Local auth logout response." },
            ),
          ),
        },
      },
    },
    "/api/providers": getOperation(
      "Catalog",
      "List provider catalog entries.",
      {
        type: "array",
        items: { $ref: "#/components/schemas/ProviderDefinition" },
      },
      catalogLocaleParameters,
    ),
    "/api/providers/{service}": getOperation(
      "Catalog",
      "Get one provider catalog entry.",
      {
        $ref: "#/components/schemas/ProviderDefinition",
      },
      [...catalogLocaleParameters, { name: "service", in: "path", required: true, schema: { type: "string" } }],
    ),
    "/api/actions": getOperation("Catalog", "List all catalog actions.", {
      type: "array",
      items: { $ref: "#/components/schemas/ActionDefinition" },
    }),
    "/api/actions/search": getOperation("Catalog", "Fuzzy keyword search over the action catalog.", {
      type: "array",
      items: { $ref: "#/components/schemas/ActionSearchResult" },
    }),
    "/v1/providers": runtimeGetOperation("Catalog", "List public provider catalog entries.", {
      description:
        "Closest HTTP analog of MCP list_apps. Category IDs remain stable; displayName is localized. MCP list_apps returns category strings.",
      parameters: [
        ...catalogLocaleParameters,
        queryParameter(
          "q",
          "Optional case-insensitive filter over service, display name, scenario, category, or auth type.",
        ),
        queryParameter("service", "Optional provider service id. Repeat to include multiple providers.", {
          type: "array",
          items: jsonSchema.string(),
        }),
      ],
      data: jsonSchema.array({ $ref: "#/components/schemas/RuntimeProviderMetadata" }),
    }),
    "/v1/actions": runtimeGetOperation("Catalog", "List action services, or actions for one service.", {
      description: "Without service, data is [{service}]. With service, data is RuntimeActionMetadata.",
      parameters: [queryParameter("service", "Provider service id. Omit to list services instead of actions.")],
      data: jsonSchema.anyOf("Runtime action index payload.", [
        jsonSchema.array({ $ref: "#/components/schemas/RuntimeActionService" }),
        jsonSchema.array({ $ref: "#/components/schemas/RuntimeActionMetadata" }),
      ]),
    }),
    "/v1/actions/search": runtimeGetOperation("Catalog", "Fuzzy keyword search over the action catalog.", {
      parameters: [
        queryParameter("q", "Search text. Provide either q or query."),
        queryParameter("query", "Alias for q. Provide either q or query."),
        queryParameter("service", "Optional provider service id."),
        queryParameter("limit", "Maximum actions to return. Defaults to 10. Maximum 50.", {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 10,
        }),
      ],
      data: jsonSchema.array({ $ref: "#/components/schemas/ActionSearchResult" }),
      errorStatuses: [400],
    }),
    ...connectionManagementPaths(),
    "/v1/apps": runtimeGetOperation("Connections", "List connected accounts.", {
      description:
        "RuntimeConnectedApp rows, not the provider catalog. Use GET /v1/providers or MCP list_apps for providers.",
      data: jsonSchema.array({ $ref: "#/components/schemas/RuntimeConnectedApp" }),
    }),
    "/v1/apps/authenticated": runtimeGetOperation(
      "Connections",
      "Return authenticated provider service IDs from the supplied candidates.",
      {
        parameters: [
          queryParameter("service", "Candidate service id to check. Repeat to check multiple services.", {
            type: "array",
            items: jsonSchema.string(),
          }),
        ],
        data: jsonSchema.array(jsonSchema.string(), {
          description: "Authenticated service IDs from the supplied candidates.",
        }),
      },
    ),
    "/v1/apps/services/{service}": runtimeGetOperation("Connections", "List connected accounts for one provider.", {
      parameters: [
        {
          name: "service",
          in: "path",
          required: true,
          schema: jsonSchema.string({ description: "Provider service identifier." }),
        },
      ],
      data: jsonSchema.array({ $ref: "#/components/schemas/RuntimeConnectedApp" }),
      errorStatuses: [400, 404],
    }),
    "/api/actions/{actionId}": getOperation("Catalog", "Get one catalog action.", {
      $ref: "#/components/schemas/ActionDefinition",
    }),
    "/api/actions/{actionId}/agent.md": getOperation("Catalog", "Get one markdown action guide.", {
      type: "string",
      description: "Markdown guide for one action.",
    }),
    "/api/custom-mcp": {
      ...getOperation("Catalog", "List administrator-defined MCP services.", {
        type: "array",
        items: { $ref: "#/components/schemas/CustomMcpService" },
      }),
      post: {
        tags: ["Catalog"],
        summary: "Register a remote MCP service.",
        description:
          "Administrator access required. Service identifiers default to the name-derived value, may be supplied at creation, and cannot be changed later. Names and service identifiers must be unique across built-in and custom providers. The endpoint and authentication layout are fixed; connection secrets use the existing connection APIs. OAuth discovers and registers a client unless manual configuration is supplied. No-auth services discover tools immediately.",
        requestBody: {
          required: true,
          content: { "application/json": { schema: z.toJSONSchema(customMcpCreateInput, { io: "input" }) } },
        },
        responses: {
          201: jsonResponse({ $ref: "#/components/schemas/CustomMcpService" }),
          400: jsonResponse(errorResponseSchema),
          409: jsonResponse(errorResponseSchema),
          502: jsonResponse(errorResponseSchema),
        },
      },
    },
    "/api/custom-mcp/{service}": {
      parameters: [{ name: "service", in: "path", required: true, schema: jsonSchema.string() }],
      ...getOperation("Catalog", "Get a custom MCP service and its saved tools.", {
        $ref: "#/components/schemas/CustomMcpService",
      }),
      patch: {
        tags: ["Catalog"],
        summary: "Rename, enable or disable a custom MCP service.",
        requestBody: {
          required: true,
          content: { "application/json": { schema: z.toJSONSchema(customMcpUpdateInput, { io: "input" }) } },
        },
        responses: {
          200: jsonResponse({ $ref: "#/components/schemas/CustomMcpService" }),
          400: jsonResponse(errorResponseSchema),
          404: jsonResponse(errorResponseSchema),
          409: jsonResponse(errorResponseSchema),
        },
      },
      delete: {
        tags: ["Catalog"],
        summary: "Delete a custom MCP service after removing its connections.",
        responses: {
          200: jsonResponse(
            jsonSchema.object({ deleted: { type: "boolean", const: true } }, { required: ["deleted"] }),
          ),
          404: jsonResponse(errorResponseSchema),
          409: jsonResponse(errorResponseSchema),
        },
      },
    },
    "/api/custom-mcp/{service}/sync": {
      parameters: [{ name: "service", in: "path", required: true, schema: jsonSchema.string() }],
      post: {
        tags: ["Catalog"],
        summary: "Discover tools using a selected MCP connection.",
        description:
          "Replaces the tool snapshot atomically. A failed discovery returns the previous tools with syncError set. Omit connectionId to reuse the previous discovery connection, or the provider default before the first successful sync.",
        requestBody: {
          required: true,
          content: { "application/json": { schema: z.toJSONSchema(customMcpSyncInput, { io: "input" }) } },
        },
        responses: {
          200: jsonResponse({ $ref: "#/components/schemas/CustomMcpService" }),
          400: jsonResponse(errorResponseSchema),
          404: jsonResponse(errorResponseSchema),
          409: jsonResponse(errorResponseSchema),
        },
      },
    },
    "/api/connections": getOperation("Connections", "List local provider connections.", {
      type: "array",
      items: { $ref: "#/components/schemas/ConnectionSummary" },
    }),
    "/api/connections/{service}": createConnectionPath(),
    "/api/oauth/configs": getOperation("OAuth", "List local OAuth client configurations.", {
      type: "array",
      items: { $ref: "#/components/schemas/OAuthClientConfigSummary" },
    }),
    "/api/oauth/clients/{id}": {
      delete: {
        tags: ["OAuth"],
        summary: "Delete an unused reusable OAuth client.",
        parameters: [{ name: "id", in: "path", required: true, schema: jsonSchema.string() }],
        responses: {
          200: jsonResponse(jsonSchema.requiredObject("Deleted client", { id: jsonSchema.string() })),
          400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
          409: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        },
      },
    },
    "/api/oauth/configs/{service}": createOAuthConfigPath(),
    "/api/oauth/authorizations": createOAuthAuthorizationPath(),
    "/api/oauth/authorizations/batch": createOAuthAuthorizationBatchPath(false),
    "/api/oauth/authorizations/batch/preview": createOAuthAuthorizationBatchPath(true),
    "/api/runtime-tokens": createRuntimeTokensPath(),
    "/api/runtime-tokens/{id}": createRuntimeTokenPath(),
    "/api/oauth-clients": createOAuthClientsPath(),
    "/api/oauth-clients/{clientId}": createOAuthClientPath(),
    "/api/oauth-clients/{clientId}/rotate-secret": createOAuthClientRotatePath(),
    "/api/runtime-policy": createRuntimePolicyPath(),
    "/api/files": createTransitFilesPath(),
    "/api/files/{fileId}": createTransitFilePath(),
    "/v1/actions/{actionId}": runPath,
    "/v1/proxy/{service}": createProxyPath(),
    "/v1/git/{service}/{connectionId}/{repository}/info/refs": gitPath("info/refs"),
    "/v1/git/{service}/{connectionId}/{repository}/git-upload-pack": gitPath("git-upload-pack"),
    "/v1/git/{service}/{connectionId}/{repository}/git-receive-pack": gitPath("git-receive-pack"),
    "/v1/providers/{service}/trigger-permissions": runtimeGetOperation(
      "Triggers",
      "Read provider-native Trigger permission guidance.",
      {
        data: { type: "array", items: { type: "object", additionalProperties: true } },
        parameters: [{ name: "service", in: "path", required: true, schema: jsonSchema.string() }],
        errorStatuses: [401, 404],
      },
    ),
    "/v1/providers/slackbot/events/verify": {
      post: {
        tags: ["Triggers"],
        summary: "Verify an inbound Slack Events API request.",
        description:
          "Requires the dedicated OOMOL_CONNECT_EVENT_VERIFY_TOKEN. The raw Slack request body is verified against the deployment-default slackbot OAuth client configuration, not a connection-specific configuration; no event is stored or scheduled.",
        security: [{ eventVerificationToken: [] }],
        parameters: [
          {
            name: "x-slack-request-timestamp",
            in: "header",
            required: true,
            schema: jsonSchema.string(),
          },
          { name: "x-slack-signature", in: "header", required: true, schema: jsonSchema.string() },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { type: "object", additionalProperties: true } },
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                properties: {
                  payload: {
                    type: "string",
                    description: "URL-encoded JSON block_actions interaction payload.",
                  },
                },
                required: ["payload"],
              },
            },
          },
        },
        responses: {
          200: jsonResponse(
            runtimeSuccessSchema({
              type: "object",
              properties: {
                valid: { type: "boolean", const: true },
                appId: { type: "string" },
                challenge: jsonSchema.nullableString("Challenge value returned for Slack URL verification."),
              },
              required: ["valid", "appId", "challenge"],
            }),
          ),
          400: jsonResponse(
            runtimeFailureSchema(),
            "invalid_event_payload: invalid JSON or unsupported Slack envelope.",
          ),
          401: jsonResponse(
            runtimeFailureSchema(),
            "unauthorized, invalid_webhook_signature, or invalid_webhook_timestamp.",
          ),
          403: jsonResponse(runtimeFailureSchema(), "webhook_app_mismatch."),
          404: jsonResponse(
            runtimeFailureSchema(),
            "event_verification_disabled: no dedicated verification token is configured.",
          ),
          409: jsonResponse(
            runtimeFailureSchema(),
            "event_verification_not_configured: default Slack App ID or Signing Secret is missing.",
          ),
          413: jsonResponse(
            runtimeFailureSchema(),
            "webhook_request_too_large: the Slack request body exceeds 64 KiB.",
          ),
          500: jsonResponse(runtimeFailureSchema(), "Internal verification failure."),
        },
      },
    },
    "/v1/providers/microsoft_teams_bot/events/verify": {
      post: {
        tags: ["Triggers"],
        summary: "Verify an inbound Microsoft Teams bot activity.",
        description:
          "Requires the dedicated OOMOL_CONNECT_EVENT_VERIFY_TOKEN in Authorization. The activity's own Bot Framework bearer token is forwarded in x-botframework-authorization and checked against the selected microsoft_teams_bot connection's Application (client) ID. The token must use RS256, match the Bot Framework issuer and audience, be current, and name the activity's documented Bot Connector serviceUrl. The token does not sign the activity body. No event is stored or scheduled.",
        security: [{ eventVerificationToken: [] }],
        parameters: [
          { name: "x-botframework-authorization", in: "header", required: true, schema: jsonSchema.string() },
          ...namedConnectionParameters,
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        responses: {
          200: jsonResponse(
            runtimeSuccessSchema({
              type: "object",
              properties: {
                valid: { type: "boolean", const: true },
                appId: { type: "string" },
                tenantId: jsonSchema.nullableString("Microsoft Entra tenant ID from the verified activity."),
                serviceUrl: { type: "string" },
                activityId: jsonSchema.nullableString("Activity ID from the verified activity."),
                conversationId: jsonSchema.nullableString("Conversation ID from the verified activity."),
                aadObjectId: jsonSchema.nullableString(
                  "Sender's Microsoft Entra object ID from the verified activity.",
                ),
                channelId: jsonSchema.nullableString("Channel named by the verified activity."),
              },
              required: [
                "valid",
                "appId",
                "tenantId",
                "serviceUrl",
                "activityId",
                "conversationId",
                "aadObjectId",
                "channelId",
              ],
            }),
          ),
          400: jsonResponse(runtimeFailureSchema(), "invalid_event_payload: invalid JSON or missing serviceUrl."),
          401: jsonResponse(
            runtimeFailureSchema(),
            "unauthorized, invalid_webhook_signature, or invalid_webhook_timestamp.",
          ),
          403: jsonResponse(runtimeFailureSchema(), "webhook_app_mismatch: the token audience is a different bot."),
          404: jsonResponse(
            runtimeFailureSchema(),
            "event_verification_disabled, or the selected connection does not exist.",
          ),
          409: jsonResponse(
            runtimeFailureSchema(),
            "event_verification_not_configured: no Microsoft Teams Bot connection with an Application (client) ID.",
          ),
          413: jsonResponse(runtimeFailureSchema(), "webhook_request_too_large: the body exceeds 64 KiB."),
          502: jsonResponse(runtimeFailureSchema(), "event_verification_unavailable: signing keys unreachable."),
          500: jsonResponse(runtimeFailureSchema(), "Internal verification failure."),
        },
      },
    },
    "/v1/providers/feishu_app_bot/events/verify": {
      post: {
        tags: ["Triggers"],
        summary: "Verify and decrypt an inbound Feishu event.",
        description:
          "Requires the dedicated OOMOL_CONNECT_EVENT_VERIFY_TOKEN in Authorization. The selected feishu_app_bot connection must contain appId, verificationToken and encryptKey. Signed callers must forward the exact original request bytes; re-serializing the JSON body changes the signed content and fails verification. The route validates the Feishu token and required signature, decrypts encrypted envelopes, and returns the trusted decrypted payload. Only URL verification challenges may omit signing headers. No event is stored or scheduled.",
        security: [{ eventVerificationToken: [] }],
        parameters: [
          { name: "x-lark-request-timestamp", in: "header", required: false, schema: jsonSchema.string() },
          { name: "x-lark-request-nonce", in: "header", required: false, schema: jsonSchema.string() },
          { name: "x-lark-signature", in: "header", required: false, schema: jsonSchema.string() },
          ...namedConnectionParameters,
        ],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
        responses: {
          200: jsonResponse(
            runtimeSuccessSchema({
              type: "object",
              properties: {
                valid: { type: "boolean", const: true },
                appId: { type: "string" },
                tenantKey: { type: "string" },
                challenge: jsonSchema.optional(jsonSchema.string()),
                payload: jsonSchema.optional({ type: "object", additionalProperties: true }),
                signatureVerified: { type: "boolean" },
              },
              required: ["valid", "appId", "tenantKey", "signatureVerified"],
            }),
          ),
          400: jsonResponse(runtimeFailureSchema(), "invalid_event_payload."),
          401: jsonResponse(
            runtimeFailureSchema(),
            "unauthorized, invalid_webhook_signature, or invalid_webhook_timestamp.",
          ),
          403: jsonResponse(runtimeFailureSchema(), "webhook_app_mismatch."),
          404: jsonResponse(
            runtimeFailureSchema(),
            "event_verification_disabled, or the selected connection does not exist.",
          ),
          409: jsonResponse(
            runtimeFailureSchema(),
            "event_verification_not_configured: appId, verificationToken or encryptKey is missing.",
          ),
          413: jsonResponse(runtimeFailureSchema(), "webhook_request_too_large: the body exceeds 64 KiB."),
          500: jsonResponse(runtimeFailureSchema(), "Internal verification failure."),
        },
      },
    },
    "/v1/providers/{service}/triggers/{triggerId}/execute": {
      post: {
        tags: ["Triggers"],
        summary: "Execute a registered Provider Trigger operation.",
        description:
          "Requires independent Trigger grants. Stateful operations require a persistent runtime token and native local connection; remote state and credentials stay server-owned.",
        parameters: [
          { name: "service", in: "path", required: true, schema: jsonSchema.string() },
          { name: "triggerId", in: "path", required: true, schema: jsonSchema.string() },
          ...namedConnectionParameters,
        ],
        requestBody: { required: true, content: { "application/json": { schema: triggerOperationSchema() } } },
        responses: {
          200: jsonResponse(runtimeSuccessSchema({})),
          400: jsonResponse(runtimeFailureSchema()),
          401: jsonResponse(runtimeFailureSchema()),
          403: jsonResponse(runtimeFailureSchema()),
          404: jsonResponse(runtimeFailureSchema()),
          409: jsonResponse(runtimeFailureSchema()),
          413: jsonResponse(runtimeFailureSchema()),
          501: jsonResponse(runtimeFailureSchema()),
          503: jsonResponse(runtimeFailureSchema()),
        },
      },
    },
    "/api/trigger-subscriptions": {
      get: {
        tags: ["Triggers"],
        summary: "List owned subscriptions and cleanup status without secrets.",
        parameters: [
          {
            name: "scope",
            in: "query",
            required: false,
            schema: scopeSchema,
            description: "Only return subscriptions whose connection belongs to this scope.",
          },
        ],
        responses: {
          200: jsonResponse({ type: "array", items: { type: "object", additionalProperties: true } }),
          400: jsonResponse(errorResponseSchema),
        },
      },
    },
    "/api/trigger-subscriptions/{id}/cancel": {
      post: {
        tags: ["Triggers"],
        summary: "Cancel a subscription with retained original credentials.",
        parameters: [{ name: "id", in: "path", required: true, schema: jsonSchema.string() }],
        responses: {
          200: jsonResponse(jsonSchema.object({ ok: jsonSchema.boolean() })),
          404: jsonResponse(errorResponseSchema),
          409: jsonResponse(errorResponseSchema),
          503: jsonResponse(errorResponseSchema),
        },
      },
    },
    "/api/trigger-subscriptions/{id}/abandon": {
      post: {
        tags: ["Triggers"],
        summary: "Explicitly abandon automatic cleanup; retain the uncleaned remote-resource record.",
        parameters: [{ name: "id", in: "path", required: true, schema: jsonSchema.string() }],
        responses: {
          200: jsonResponse(jsonSchema.object({ ok: jsonSchema.boolean() })),
          404: jsonResponse(errorResponseSchema),
          409: jsonResponse(errorResponseSchema),
        },
      },
    },
    "/api/scopes/{scope}": {
      delete: {
        tags: ["Access"],
        summary:
          "Delete a scope: revoke its tokens, cancel its authorizations and triggers, remove its connections, runs and files.",
        parameters: [
          {
            name: "scope",
            in: "path",
            required: true,
            schema: scopeSchema,
            description: "The scope to offboard. Other scopes are not touched.",
          },
        ],
        responses: {
          200: jsonResponse({
            type: "object",
            properties: {
              scope: { type: "string" },
              complete: { type: "boolean" },
              deleted: { type: "object", additionalProperties: { type: "integer" } },
              failures: { type: "array", items: { type: "object", additionalProperties: true } },
            },
            required: ["scope", "complete", "deleted", "failures"],
          }),
          207: jsonResponse({ type: "object", additionalProperties: true }),
          400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        },
      },
    },
    "/api/runs": createRunsPath(),
    "/api/runs/stats": createRunStatsPath(),
    "/api/runs/{id}": createRunDetailPath(),
    "/mcp": createMcpPath(),
    "/mcp/tools": getOperation("MCP", "List discovery-oriented MCP tool summaries.", {
      type: "object",
      properties: {
        tools: { type: "array", items: { type: "object", additionalProperties: true } },
      },
      required: ["tools"],
    }),
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "OOMOL Connect Local Runtime",
      version: "0.1.0",
    },
    tags: [
      { name: "System", description: "Runtime health and server-level status." },
      { name: "Catalog", description: "Provider and action metadata used by users and agents." },
      { name: "Connections", description: "Local provider credentials and connection state." },
      { name: "OAuth", description: "Local OAuth client configuration and authorization flow." },
      { name: "Access", description: "Runtime execution policy and bearer tokens for /v1 and MCP clients." },
      { name: "Files", description: "Local temporary file transit for provider actions." },
      { name: "Runs", description: "Local action execution and recent run history." },
      {
        name: "Triggers",
        description: "Registered provider Trigger operations and owned remote subscription cleanup.",
      },
      { name: "Git", description: "Git Smart HTTP for local connections." },
      { name: "Proxy", description: "Provider API proxy requests using the selected local or SaaS connection." },
      { name: "MCP", description: "Stateless MCP POST endpoint and tool metadata." },
    ],
    paths,
    components: {
      securitySchemes: {
        eventVerificationToken: {
          type: "http",
          scheme: "bearer",
          description: "Dedicated OOMOL_CONNECT_EVENT_VERIFY_TOKEN; admin and runtime tokens are not accepted.",
        },
      },
      schemas: {
        CustomMcpService: jsonSchema.object(
          {
            service: jsonSchema.string(),
            displayName: jsonSchema.string(),
            endpoint: jsonSchema.string(),
            transport: { type: "string", enum: ["streamable_http", "sse"] },
            enabled: jsonSchema.boolean(),
            revision: jsonSchema.string(),
            auth: {
              type: "object",
              description:
                "Authentication layout without connection secrets. OAuth contains the resolved definition, not client credentials.",
            },
            actions: jsonSchema.array({ $ref: "#/components/schemas/ActionDefinition" }),
            syncConnectionId: jsonSchema.string(),
            syncedAt: jsonSchema.string(),
            syncError: jsonSchema.string(),
          },
          { required: ["service", "displayName", "endpoint", "transport", "enabled", "revision", "auth", "actions"] },
        ),

        ActionDefinition: jsonSchema.unknownObject("Public action catalog definition with runtime execution status."),
        LocalAuthSession: jsonSchema.object(
          {
            adminAuthConfigured: jsonSchema.boolean({
              description: "Whether the local admin API requires an admin bearer token.",
            }),
            authenticated: jsonSchema.boolean({
              description: "Whether this request is authenticated for local admin APIs.",
            }),
          },
          {
            required: ["adminAuthConfigured", "authenticated"],
            description: "Local web console admin authentication state.",
          },
        ),
        ActionSearchResult: jsonSchema.object(
          {
            id: jsonSchema.string({ description: "The unique action identifier." }),
            service: jsonSchema.string({ description: "The provider service that owns the action." }),
            name: jsonSchema.string({ description: "The provider-scoped action name." }),
            description: jsonSchema.string({ description: "The action description." }),
            operationType: {
              type: "string",
              enum: ["read", "write", "destructive"],
              description: "Whether the action reads, changes, or destructively changes provider state.",
            },
            authenticated: jsonSchema.boolean({
              description: "Whether the provider service has an authenticated local connection.",
            }),
            inputSchema: jsonSchema.unknownObject("The normalized JSON Schema for the action input."),
            outputSchema: jsonSchema.unknownObject("The normalized JSON Schema for the action output."),
          },
          {
            required: [
              "id",
              "service",
              "name",
              "description",
              "operationType",
              "authenticated",
              "inputSchema",
              "outputSchema",
            ],
            description: "A single action returned by fuzzy keyword search.",
          },
        ),
        RuntimeProviderMetadata: jsonSchema.object(
          {
            service: jsonSchema.string({ description: "Provider service identifier." }),
            displayName: jsonSchema.string({ description: "Human-readable provider name." }),
            iconUrl: jsonSchema.nullable(jsonSchema.string({ description: "Provider icon URL." })),
            homepageUrl: jsonSchema.nullable(jsonSchema.string({ description: "Provider homepage URL." })),
            scenario: jsonSchema.string({ description: "Broad task-oriented provider discovery scenario." }),
            categories: jsonSchema.array(
              jsonSchema.object(
                {
                  id: jsonSchema.string(),
                  displayName: jsonSchema.string(),
                },
                { required: ["id", "displayName"], description: "Catalog category." },
              ),
            ),
            authTypes: jsonSchema.array(jsonSchema.string(), { description: "Supported authentication types." }),
          },
          {
            required: ["service", "displayName", "iconUrl", "homepageUrl", "scenario", "categories", "authTypes"],
            description: "Public provider catalog row from GET /v1/providers.",
          },
        ),
        RuntimeActionService: jsonSchema.object(
          {
            service: jsonSchema.string({ description: "Provider service identifier." }),
          },
          {
            required: ["service"],
            description: "Service index row from GET /v1/actions when service is omitted.",
          },
        ),
        RuntimeActionMetadata: jsonSchema.object(
          {
            id: jsonSchema.string({ description: "Full action id, usually <service>.<name>." }),
            service: jsonSchema.string({ description: "Provider service that owns the action." }),
            name: jsonSchema.string({ description: "Provider-scoped action name." }),
            description: jsonSchema.string({ description: "Action description." }),
            operationType: {
              type: "string",
              enum: ["read", "write", "destructive"],
              description: "Whether the action reads, changes, or destructively changes provider state.",
            },
            requiredScopes: jsonSchema.array(jsonSchema.string()),
            providerPermissions: jsonSchema.array(jsonSchema.string()),
            inputSchema: jsonSchema.unknownObject("Normalized JSON Schema for the action input."),
            outputSchema: jsonSchema.unknownObject("Normalized JSON Schema for the action output."),
            followUpActions: jsonSchema.array(
              jsonSchema.object(
                { actionId: jsonSchema.string() },
                { required: ["actionId"], description: "Follow-up action." },
              ),
            ),
            asyncLifecycle: jsonSchema.nullable(jsonSchema.unknownObject("Start/status/cancel action ids.")),
            execution: jsonSchema.object(
              {
                locallyExecutable: jsonSchema.boolean(),
                catalogOnly: jsonSchema.boolean(),
                requiredAuthTypes: jsonSchema.array(jsonSchema.string()),
                authTypesSource: {
                  type: "string",
                  enum: ["action", "provider"],
                  description:
                    "Whether authentication types are declared by this action or inherited from the provider.",
                },
                noAuthRunnable: jsonSchema.boolean(),
                needsCredential: jsonSchema.boolean(),
              },
              {
                required: [
                  "locallyExecutable",
                  "catalogOnly",
                  "requiredAuthTypes",
                  "authTypesSource",
                  "noAuthRunnable",
                  "needsCredential",
                ],
                description: "Runtime execution status.",
              },
            ),
          },
          {
            required: [
              "id",
              "service",
              "name",
              "description",
              "operationType",
              "requiredScopes",
              "providerPermissions",
              "inputSchema",
              "outputSchema",
              "followUpActions",
              "asyncLifecycle",
              "execution",
            ],
            description: "Public runtime action metadata.",
          },
        ),
        RuntimeConnectedApp: jsonSchema.object(runtimeConnectionProperties, {
          required: [
            "id",
            "service",
            "status",
            "alias",
            "authType",
            "displayName",
            "accountLabel",
            "isDefault",
            "scopes",
          ],
          description: "Connected account from GET /v1/apps.",
        }),
        ConnectionSummary: jsonSchema.object(
          {
            id: jsonSchema.string({ description: "Stable local connection identifier." }),
            providerAccountId: jsonSchema.string({
              description: "Provider account identity from the stored credential profile.",
            }),
            service: jsonSchema.string({ description: "Provider service identifier." }),
            scope: jsonSchema.string({ description: "Isolation scope of a stored connection. Absent when unscoped." }),
            authType: jsonSchema.string({ description: "Connection authentication type." }),
            configured: jsonSchema.boolean({ description: "Whether the provider is connected." }),
            notion: notionConnectionSchema,
            sharedWith: jsonSchema.array(jsonSchema.string(), {
              description: "Other services using the same grant. Console only.",
            }),
            oauthAuthorizationId: jsonSchema.string({
              description: "Completed OAuth consent state. Omitted for legacy and non-OAuth connections.",
            }),
            virtual: jsonSchema.boolean({
              description: "Whether the connection needs no stored secret.",
            }),
            profile: jsonSchema.object(
              {
                accountId: jsonSchema.string({
                  description: "Provider-side account, user, workspace, bot, or token identifier.",
                }),
                displayName: jsonSchema.string({
                  description: "Human-readable account label shown to users and agents.",
                }),
                grantedScopes: {
                  type: "array",
                  items: { type: "string" },
                  description: "Provider-native scopes granted to the stored credential, when known.",
                },
              },
              {
                required: ["accountId", "displayName", "grantedScopes"],
                description: "Stable provider account identity safe for users and agents.",
              },
            ),
          },
          {
            required: ["id", "service", "authType", "configured", "virtual", "profile"],
            description: "Local provider connection summary.",
          },
        ),
        ErrorResponse: errorResponseSchema,
        ConnectionUpsertRequest: createConnectionUpsertRequestSchema(),
        OAuthClientConfigSummary: jsonSchema.object(
          {
            service: jsonSchema.string({ description: "Provider service identifier." }),
            configured: jsonSchema.boolean({
              description: "Whether a local OAuth client config is configured.",
            }),
            customClientAvailable: jsonSchema.boolean({
              description: "Whether the console may use a connection-scoped OAuth client for this provider.",
            }),
            clientRef: jsonSchema.string({ description: "Current client selection for the admin console." }),
            clientOptions: jsonSchema.array(
              jsonSchema.requiredObject("Compatible clients, listed only in the admin console.", {
                id: jsonSchema.string(),
                name: jsonSchema.string(),
                clientId: jsonSchema.string(),
                services: jsonSchema.array(jsonSchema.string()),
                expectedRedirectUri: jsonSchema.string(),
              }),
            ),
            clientId: jsonSchema.nullable(jsonSchema.string({ description: "Configured OAuth client id." })),
            expectedRedirectUri: jsonSchema.string({
              description:
                "Callback URL to configure in the provider OAuth app: the configured override, else the runtime callback.",
            }),
            redirectUri: jsonSchema.nullable(
              jsonSchema.string({
                description: "Configured redirect URI override, or null when the runtime callback is used.",
              }),
            ),
            auth: jsonSchema.unknownObject("Provider OAuth capability metadata."),
            requestedScopes: jsonSchema.nullable(
              jsonSchema.array(jsonSchema.string(), {
                description: "Configured scope subset, or null when provider defaults are used.",
              }),
            ),
            effectiveScopes: jsonSchema.array(jsonSchema.string(), {
              description: "Scopes the runtime will include in new authorization requests.",
            }),
            configSource: jsonSchema.nullable(
              jsonSchema.stringEnum(
                "Where the effective client comes from: OAUTH_<SERVICE>_* deployment variables, or the config stored through this API; null when none is configured.",
                ["environment", "stored"],
              ),
            ),
          },
          {
            required: [
              "service",
              "configured",
              "customClientAvailable",
              "clientId",
              "expectedRedirectUri",
              "redirectUri",
              "auth",
              "requestedScopes",
              "effectiveScopes",
              "configSource",
            ],
            description: "OAuth client config summary safe for the local console.",
          },
        ),
        OAuthClientConfigRequest: oauthClientConfigRequestSchema,
        OAuthClientSummary: oauthClientSummarySchema(),
        RuntimeTokenSummary: jsonSchema.object(
          {
            id: jsonSchema.string({ description: "Runtime token identifier." }),
            name: jsonSchema.string({ description: "User-facing token label." }),
            allowedActions: policyRuleArraySchema("Action allow rules applied to this stored runtime token."),
            blockedActions: policyRuleArraySchema("Action block rules applied to this stored runtime token."),
            allowedProxies: policyRuleArraySchema(
              "Provider proxies explicitly granted to this token. An empty list grants no proxy access.",
            ),
            allowedConnections: connectionIdArraySchema(
              "Stable connection IDs granted to this stored runtime token. An empty list is unrestricted connection access. IDs are opaque values returned by the connection APIs. Virtual no_auth connections do not require grants.",
            ),
            allowedTriggers: policyRuleArraySchema(
              "Trigger IDs explicitly granted to this token. Omit or leave empty to deny all Trigger operations.",
            ),
            allowedGit: gitGrantArraySchema(),
            scope: jsonSchema.string({
              description: "Immutable isolation scope; see docs/scopes.md.",
            }),
            allowConnect: jsonSchema.boolean({
              description:
                "A scoped token with this flag can also start, reconnect and read connections of its own scope through /v1/connections without the administrator token.",
            }),
            createdAt: jsonSchema.string({ description: "Creation timestamp." }),
            lastUsedAt: jsonSchema.string({ description: "Last successful use timestamp." }),
          },
          {
            required: [
              "id",
              "name",
              "allowedActions",
              "blockedActions",
              "allowedProxies",
              "allowedConnections",
              "allowedTriggers",
              "allowedGit",
              "createdAt",
            ],
            description: "Runtime API token summary. Plaintext tokens and token hashes are not returned.",
          },
        ),
        RuntimeTokenCreateRequest: jsonSchema.object(
          {
            name: jsonSchema.string({ description: "User-facing token label." }),
            allowedActions: policyRuleArraySchema("Optional action allow rules for the new token."),
            blockedActions: policyRuleArraySchema("Optional action block rules for the new token."),
            allowedProxies: policyRuleArraySchema(
              "Optional provider proxy grants for the new token. Omit or leave empty to deny proxy access.",
            ),
            allowedConnections: connectionIdArraySchema(
              "Optional stable connection IDs granted to the new token. Omit or leave empty for unrestricted connection access. A non-empty list matches exact opaque IDs returned by the connection APIs. Virtual no_auth connections do not require grants. Every token is limited to its own scope.",
            ),
            allowedTriggers: policyRuleArraySchema(
              "Trigger IDs explicitly granted to this token. Omit or leave empty to deny all Trigger operations.",
            ),
            allowedGit: gitGrantArraySchema(),
            scope: {
              ...scopeSchema,
              description:
                "Optional opaque isolation scope, 1 to 128 characters of letters, digits, '.', '_', ':' and '-' (excluding '.' and '..'). Fixed for the life of the token.",
            },
            allowConnect: jsonSchema.boolean({
              description:
                "Let this scoped token start, reconnect and read connections of its own scope through /v1/connections. Requires scope.",
            }),
          },
          {
            required: ["name"],
            description: "Runtime token creation request.",
          },
        ),
        TokenPolicy: jsonSchema.object(
          {
            allowedActions: policyRuleArraySchema("Action allow rules for this token."),
            blockedActions: policyRuleArraySchema("Action block rules for this token."),
            allowedProxies: policyRuleArraySchema(
              "Provider proxies explicitly granted to this token. An empty list grants no proxy access.",
            ),
            allowedConnections: connectionIdArraySchema(
              "Stable connection IDs granted to this stored token. An empty list is unrestricted connection access. A non-empty list matches exact opaque IDs returned by the connection APIs. Virtual no_auth connections do not require grants.",
            ),
            allowedTriggers: policyRuleArraySchema(
              "Trigger IDs explicitly granted to this token. Omit or leave empty to deny all Trigger operations.",
            ),
            allowedGit: gitGrantArraySchema(),
          },
          {
            required: ["allowedActions", "blockedActions", "allowedProxies", "allowedConnections"],
            description:
              "Complete replacement of one stored runtime token's Action, Trigger, Git, proxy, and connection permissions.",
          },
        ),
        PolicyRules: policyRulesSchema(),
        RuntimePolicyState: jsonSchema.object(
          {
            deployment: { $ref: "#/components/schemas/PolicyRules" },
            runtime: { $ref: "#/components/schemas/PolicyRules" },
            updatedAt: jsonSchema.string({ description: "Last Runtime policy update timestamp, when configured." }),
          },
          {
            required: ["deployment", "runtime"],
            description: "Deployment and persisted Runtime policy layers. Deployment rules are read-only.",
          },
        ),
        PolicyCheck: jsonSchema.object(
          {
            source: { type: "string", enum: ["deployment", "runtime", "token"] },
            outcome: { type: "string", enum: ["allow_match", "block_match", "allow_miss"] },
            rule: jsonSchema.string({ description: "First matching policy rule, when one matched." }),
          },
          {
            required: ["source", "outcome"],
            description: "One policy layer's decisive or matching check.",
          },
        ),
        PolicyDecision: jsonSchema.object(
          {
            allowed: jsonSchema.boolean({ description: "Whether policy permits execution." }),
            code: {
              type: "string",
              enum: [
                "action_not_allowed",
                "action_blocked",
                "proxy_not_allowed",
                "proxy_blocked",
                "connection_not_allowed",
              ],
            },
            message: jsonSchema.string({ description: "Policy denial message." }),
            checks: {
              type: "array",
              maxItems: 3,
              items: { $ref: "#/components/schemas/PolicyCheck" },
            },
          },
          {
            required: ["allowed", "checks"],
            description: "Layered execution policy decision. code and message are present on denial.",
          },
        ),
        TransitFileUpload: jsonSchema.object(
          {
            fileId: jsonSchema.string({ description: "Opaque local transit file identifier." }),
            downloadUrl: jsonSchema.string({ description: "URL that serves the uploaded file." }),
            sizeBytes: jsonSchema.number({ description: "Uploaded file size in bytes." }),
            name: jsonSchema.string({ description: "Original uploaded filename." }),
            mimeType: jsonSchema.string({ description: "Uploaded file MIME type." }),
          },
          {
            required: ["fileId", "downloadUrl", "sizeBytes", "name", "mimeType"],
            description: "Local transit file upload response.",
          },
        ),
        ProviderDefinition: jsonSchema.looseObject(
          "Public provider catalog definition. Localized responses preserve category IDs and supply their display names separately.",
          {
            categoryDisplayNames: jsonSchema.record(
              "Localized display names keyed by unchanged category ID.",
              jsonSchema.string(),
            ),
          },
        ),
        RunLog: jsonSchema.object(
          {
            id: jsonSchema.string({ description: "Run identifier." }),
            service: jsonSchema.string({ description: "Provider service that owns the executed action." }),
            actionId: jsonSchema.string({ description: "Executed action id." }),
            caller: jsonSchema.string({
              description: "Runtime entry point that executed the run.",
            }),
            startedAt: jsonSchema.string({ description: "Start timestamp." }),
            completedAt: jsonSchema.string({ description: "Completion timestamp." }),
            durationMs: jsonSchema.number({ description: "Run duration in milliseconds." }),
            ok: jsonSchema.boolean({ description: "Whether the run succeeded." }),
            connectionProfile: jsonSchema.unknownObject(
              "Provider account identity that the action used, when a connection was available.",
            ),
            connectionId: jsonSchema.string({ description: "Stable connection identifier used by the run." }),
            runtimeTokenId: jsonSchema.string({ description: "Stored runtime token identifier used by the run." }),
            scope: jsonSchema.string({
              description: "Isolation scope of the token that made the run. Absent when unscoped.",
            }),
            policy: { $ref: "#/components/schemas/PolicyDecision" },
            inputSummary: {
              description: "Redacted action input summary.",
            },
            outputSummary: {
              description: "Redacted action output summary.",
            },
            errorCode: jsonSchema.string({ description: "Error code when the run failed." }),
            errorMessage: jsonSchema.string({ description: "Error message when the run failed." }),
          },
          {
            required: ["id", "service", "actionId", "caller", "startedAt", "completedAt", "durationMs", "ok"],
            description: "Recent action run entry.",
          },
        ),
        RunLogPage: jsonSchema.object(
          {
            items: {
              type: "array",
              items: { $ref: "#/components/schemas/RunLog" },
              description: "Run entries for this page.",
            },
            nextCursor: jsonSchema.string({ description: "Cursor for the next page, when more runs are available." }),
          },
          {
            required: ["items"],
            description: "Paginated action run list.",
          },
        ),
      },
    },
  };
}

function createTransitFilesPath(): Record<string, unknown> {
  return {
    post: {
      tags: ["Files"],
      summary: "Upload one local transit file.",
      description: "Stores one temporary local file and returns a download URL for connector actions.",
      parameters: [
        {
          name: "scope",
          in: "query",
          required: false,
          schema: scopeSchema,
          description: "Optional isolation scope to bind the uploaded file to.",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: jsonSchema.object(
              {
                file: { type: "string", format: "binary", description: "File content to upload." },
              },
              {
                required: ["file"],
                description: "Transit file upload request.",
              },
            ),
          },
        },
      },
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/TransitFileUpload" }),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        413: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createTransitFilePath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Files"],
      summary: "Download one local transit file.",
      parameters: [
        {
          name: "fileId",
          in: "path",
          required: true,
          schema: jsonSchema.string({ description: "Opaque local transit file identifier." }),
        },
      ],
      responses: {
        200: {
          description: "Transit file bytes.",
          content: {
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
    delete: {
      tags: ["Files"],
      summary: "Delete one local transit file.",
      parameters: [
        {
          name: "fileId",
          in: "path",
          required: true,
          schema: jsonSchema.string({ description: "Opaque local transit file identifier." }),
        },
      ],
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            {
              fileId: jsonSchema.string(),
              deleted: jsonSchema.boolean(),
            },
            {
              required: ["fileId", "deleted"],
              description: "Transit file deletion response.",
            },
          ),
        ),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createRuntimeTokensPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Access"],
      summary: "List runtime API token summaries.",
      responses: {
        200: jsonResponse({
          type: "array",
          items: { $ref: "#/components/schemas/RuntimeTokenSummary" },
        }),
      },
    },
    post: {
      tags: ["Access"],
      summary: "Create a runtime API token.",
      description: `The plaintext token is returned once. Only a hash is stored locally. Policy request bodies must not exceed ${policyRequestMaxBytes} bytes.`,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/RuntimeTokenCreateRequest" },
          },
        },
      },
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            {
              token: jsonSchema.string({ description: "Plaintext runtime bearer token. Store it now." }),
              record: { $ref: "#/components/schemas/RuntimeTokenSummary" },
            },
            {
              required: ["token", "record"],
              description: "Runtime token creation response.",
            },
          ),
        ),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        413: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createRuntimeTokenPath(): Record<string, unknown> {
  return {
    put: {
      tags: ["Access"],
      summary: "Replace one stored runtime token's permissions.",
      description: `Policy request bodies must not exceed ${policyRequestMaxBytes} bytes.`,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/TokenPolicy" },
          },
        },
      },
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/RuntimeTokenSummary" }),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        413: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
    delete: {
      tags: ["Access"],
      summary: "Revoke a runtime API token.",
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            {
              id: jsonSchema.string(),
              revoked: jsonSchema.boolean(),
            },
            {
              required: ["id", "revoked"],
              description: "Runtime token revocation response.",
            },
          ),
        ),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function oauthClientSummarySchema(): Record<string, unknown> {
  return jsonSchema.object(
    {
      clientId: jsonSchema.string({ description: "Opaque client identifier." }),
      clientName: jsonSchema.string({ description: "User-facing client name." }),
      registrationType: jsonSchema.string({ description: "How the client was registered: manual, dcr, or cimd." }),
      redirectUris: jsonSchema.array(jsonSchema.string(), { description: "Registered exact-match redirect URIs." }),
      scopes: jsonSchema.array(jsonSchema.string(), { description: "Grantable scopes." }),
      tokenEndpointAuthMethod: jsonSchema.string({ description: "Token endpoint authentication method." }),
      hasSecret: jsonSchema.boolean({
        description: "Whether a client secret is configured. The secret itself is never returned after creation.",
      }),
      metadataDocumentUrl: jsonSchema.string({ description: "CIMD document URL, for cimd clients." }),
      createdAt: jsonSchema.string({ description: "Creation timestamp." }),
      rotatedAt: jsonSchema.string({ description: "Last secret rotation timestamp." }),
    },
    {
      required: [
        "clientId",
        "clientName",
        "registrationType",
        "redirectUris",
        "scopes",
        "tokenEndpointAuthMethod",
        "hasSecret",
        "createdAt",
      ],
      description: "OAuth client registered for inbound MCP authorization.",
    },
  );
}

function createOAuthClientsPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Access"],
      summary: "List OAuth clients registered for inbound MCP authorization.",
      responses: {
        200: jsonResponse({ type: "array", items: { $ref: "#/components/schemas/OAuthClientSummary" } }),
      },
    },
    post: {
      tags: ["Access"],
      summary: "Manually register an OAuth client.",
      description:
        "The client secret, when the token endpoint auth method is not none, is returned once and stored only as a hash.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: jsonSchema.object(
              {
                clientName: jsonSchema.string(),
                redirectUris: jsonSchema.array(jsonSchema.string()),
                scopes: jsonSchema.array(jsonSchema.string()),
                tokenEndpointAuthMethod: jsonSchema.string({
                  description: "One of: none, client_secret_basic, client_secret_post.",
                }),
              },
              { required: ["clientName", "redirectUris"], description: "Manual OAuth client registration request." },
            ),
          },
        },
      },
      responses: {
        201: jsonResponse(
          jsonSchema.object(
            {
              client: { $ref: "#/components/schemas/OAuthClientSummary" },
              clientSecret: jsonSchema.string({
                description: "Plaintext client secret, shown once. Absent for public clients.",
              }),
            },
            { required: ["client"], description: "OAuth client creation response." },
          ),
        ),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        413: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createOAuthClientPath(): Record<string, unknown> {
  return {
    put: {
      tags: ["Access"],
      summary: "Update an OAuth client's name, redirect URIs, or scopes.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: jsonSchema.object(
              {
                clientName: jsonSchema.string(),
                redirectUris: jsonSchema.array(jsonSchema.string()),
                scopes: jsonSchema.array(jsonSchema.string()),
              },
              { description: "OAuth client update request; omitted fields keep their values." },
            ),
          },
        },
      },
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/OAuthClientSummary" }, "The updated OAuth client."),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        413: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
    delete: {
      tags: ["Access"],
      summary: "Delete an OAuth client and revoke all tokens it received.",
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            { id: jsonSchema.string(), deleted: jsonSchema.boolean() },
            { required: ["id", "deleted"], description: "OAuth client deletion response." },
          ),
        ),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createOAuthClientRotatePath(): Record<string, unknown> {
  return {
    post: {
      tags: ["Access"],
      summary: "Rotate an OAuth client secret.",
      description: "The new secret is returned once; the previous secret stops working immediately.",
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            { clientSecret: jsonSchema.string() },
            { required: ["clientSecret"], description: "Secret rotation response." },
          ),
        ),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createRuntimePolicyPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Access"],
      summary: "Read deployment and persisted Runtime policy layers.",
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/RuntimePolicyState" }),
        500: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
    put: {
      tags: ["Access"],
      summary: "Replace the persisted Runtime Action, Trigger, and proxy policy.",
      description: `Deployment policy remains read-only. Block rules take precedence and non-empty allowlists intersect. Policy request bodies must not exceed ${policyRequestMaxBytes} bytes.`,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/PolicyRules" },
          },
        },
      },
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/RuntimePolicyState" }),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        413: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        500: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function policyRulesSchema(): JsonSchema {
  return jsonSchema.object(
    {
      allowedActions: policyRuleArraySchema("Action allow rules."),
      blockedActions: policyRuleArraySchema("Action block rules."),
      allowedProxies: policyRuleArraySchema("Proxy service allow rules."),
      blockedProxies: policyRuleArraySchema("Proxy service block rules."),
      allowedTriggers: policyRuleArraySchema(
        "Trigger allow rules. Non-empty allowlists intersect across policy layers.",
      ),
      blockedTriggers: policyRuleArraySchema("Trigger block rules override all grants."),
      allowedGit: policyRuleArraySchema("Git allow rules such as github.read or github.write."),
      blockedGit: policyRuleArraySchema("Git block rules override grants."),
    },
    {
      required: ["allowedActions", "blockedActions", "allowedProxies", "blockedProxies"],
      description: "One policy layer for Actions, proxies, Triggers and Git.",
    },
  );
}

function policyRuleArraySchema(description: string): JsonSchema {
  return {
    type: "array",
    maxItems: policyRuleListMaxItems,
    items: {
      type: "string",
      minLength: 1,
      maxLength: policyRuleMaxBytes,
      description: `Policy rule. The server enforces a ${policyRuleMaxBytes}-byte UTF-8 limit.`,
    },
    description,
  };
}

function connectionIdArraySchema(description: string): JsonSchema {
  return {
    type: "array",
    maxItems: policyRuleListMaxItems,
    items: jsonSchema.string({
      minLength: 1,
      maxLength: policyRuleMaxBytes,
      description: "Opaque stable connection ID returned by a connection API.",
    }),
    description,
  };
}

function createMcpPath(): unknown {
  return {
    post: {
      tags: ["MCP"],
      summary: "Handle stateless MCP JSON-RPC POST requests.",
      responses: {
        "200": {
          description: "MCP JSON-RPC response.",
          content: {
            "application/json": {
              schema: { type: "object", additionalProperties: true },
            },
          },
        },
      },
    },
  };
}

function createRunsPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Runs"],
      summary: "List recent local action runs.",
      parameters: [
        {
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          description: "Maximum number of runs to return.",
        },
        {
          name: "cursor",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "Cursor returned by the previous page.",
        },
        {
          name: "service",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "Only return runs whose action id belongs to this service.",
        },
        {
          name: "actionId",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: 256 },
          description: "Only return runs for this exact action id.",
        },
        {
          name: "caller",
          in: "query",
          required: false,
          schema: { type: "string", enum: ["http", "mcp", "web"] },
          description: "Only return runs from this runtime entry point.",
        },
        {
          name: "ok",
          in: "query",
          required: false,
          schema: { type: "boolean" },
          description: "Only return successful or failed runs.",
        },
        {
          name: "scope",
          in: "query",
          required: false,
          schema: scopeSchema,
          description: "Only return runs made with a runtime token of this scope.",
        },
      ],
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/RunLogPage" }),
      },
    },
    delete: {
      tags: ["Runs"],
      summary: "Delete every run recorded for one scope.",
      parameters: [
        {
          name: "scope",
          in: "query",
          required: true,
          schema: scopeSchema,
          description: "The scope whose run history is removed, for example when a tenant is offboarded.",
        },
      ],
      responses: {
        200: jsonResponse(jsonSchema.object({ scope: jsonSchema.string(), deleted: jsonSchema.integer() })),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createRunStatsPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Runs"],
      summary: "Aggregate retained runs by local start date and service.",
      parameters: [
        {
          name: "days",
          in: "query",
          schema: { type: "integer", minimum: 1, maximum: 365, default: 30 },
          description: "Number of calendar days ending today.",
        },
        {
          name: "timeZone",
          in: "query",
          schema: { type: "string", default: "UTC" },
          description: "Time zone for calendar days, e.g. America/New_York.",
        },
        {
          name: "scope",
          in: "query",
          schema: scopeSchema,
          description: "Only aggregate runs recorded for this scope.",
        },
      ],
      responses: {
        200: jsonResponse(
          jsonSchema.requiredObject("Unpaginated statistics over retained runs.", {
            dates: jsonSchema.array("All requested dates, oldest first.", jsonSchema.string({ format: "date" })),
            retentionLimit: jsonSchema.integer("Configured run retention limit across all scopes."),
            buckets: jsonSchema.array(
              "Groups ordered by latest run start time, newest first, then by service.",
              jsonSchema.requiredObject("One nonempty date and service group.", {
                date: jsonSchema.string({ format: "date" }),
                service: jsonSchema.string(),
                total: jsonSchema.integer("Total runs including failures."),
                failed: jsonSchema.integer("Failed runs."),
                durationMs: jsonSchema.number("Sum of run durations in milliseconds."),
              }),
            ),
          }),
        ),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createRunDetailPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Runs"],
      summary: "Get one local action run.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
          description: "Action execution identifier.",
        },
      ],
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/RunLog" }),
        404: jsonResponse({ type: "object", additionalProperties: true }),
      },
    },
  };
}

function createRunPath(): Record<string, unknown> {
  return {
    get: {
      tags: ["Catalog"],
      summary: "Get one runtime action.",
      parameters: [actionIdParameter],
      responses: {
        200: jsonResponse(runtimeSuccessSchema({ $ref: "#/components/schemas/RuntimeActionMetadata" })),
        404: jsonResponse(runtimeFailureSchema(actionFailureMetaSchema), "unknown_action."),
      },
    },
    post: {
      tags: ["Runs"],
      summary: "Execute a runtime action.",
      description:
        "Use the action catalog to discover provider-specific input and output schemas. For a compact strongly typed OpenAPI document for one action, request /openapi.json?actionId=<actionId>. " +
        saasExecutionDescription +
        actionIdempotencyDescription,
      parameters: [actionIdParameter, idempotencyKeyParameter, ...namedConnectionParameters],
      requestBody: actionRunBody(
        jsonSchema.unknownObject("Action input matching the catalog schema. Omitted input is treated as {}."),
        "Generic action run creation request.",
      ),
      responses: actionRunResponses(jsonSchema.unknown("Action output matching the catalog schema.")),
    },
  };
}

function gitGrantArraySchema(): JsonSchema {
  return jsonSchema.array(
    jsonSchema.object(
      {
        connectionId: jsonSchema.string({ minLength: 1, maxLength: policyRuleMaxBytes }),
        repository: jsonSchema.string({
          pattern: gitRepositoryPattern.source,
          maxLength: policyRuleMaxBytes,
          description: "Exact namespace and repository name without the transport suffix.",
        }),
        access: { type: "string", enum: ["read", "write"] },
      },
      { required: ["connectionId", "repository", "access"] },
    ),
    {
      maxItems: policyRuleListMaxItems,
      description: "Write includes read. Omit or leave empty to deny all Git access.",
    },
  );
}

function gitPath(endpoint: "info/refs" | "git-upload-pack" | "git-receive-pack"): Record<string, unknown> {
  const discovery = endpoint === "info/refs";
  const binary = { schema: { type: "string", format: "binary" } };
  return {
    parameters: ["service", "connectionId", "repository"].map((name) => ({
      in: "path",
      name,
      required: true,
      schema: { type: "string" },
    })),
    [discovery ? "get" : "post"]: {
      tags: ["Git"],
      summary: `Git Smart HTTP ${endpoint}`,
      description:
        "Requires a runtime token with an exact allowedGit grant. Use the full slash-separated repository path including .git, for example owner/project.git. Receive-pack discovery and RPC require write access.",
      parameters: discovery
        ? [
            {
              in: "query",
              name: "service",
              required: true,
              schema: { type: "string", enum: ["git-upload-pack", "git-receive-pack"] },
            },
          ]
        : [],
      requestBody: discovery
        ? undefined
        : { required: true, content: { [`application/x-${endpoint}-request`]: binary } },
      responses: {
        200: {
          description: "Git advertisement or RPC result",
          content: discovery
            ? {
                "application/x-git-upload-pack-advertisement": binary,
                "application/x-git-receive-pack-advertisement": binary,
              }
            : { [`application/x-${endpoint}-result`]: binary },
        },
        403: { description: "Git operation or connection denied" },
        404: { description: "Unknown provider, connection or repository" },
        501: { description: "Git requires a local connection" },
        502: { description: "Invalid upstream response or redirect" },
        default: { description: "Request, transport or upstream error" },
      },
    },
  };
}

function createProxyPath(): Record<string, unknown> {
  return {
    post: {
      tags: ["Proxy"],
      summary: "Proxy one provider API request.",
      description:
        "Executes through the selected connection. When a local provider proxy built on the shared proxy answers with a non-redirect error status, the failure envelope carries data.status and the provider response headers in data.headers, in the same shape as a success; an unfollowed redirect carries no headers, and hand-written provider proxies don't return error headers yet. Local connections use the local provider proxy; SaaS connections use the project proxy without loading local credentials. SaaS accepts GET/POST/PUT/PATCH/DELETE, primitive query values, string non-authentication headers and JSON/text bodies only; accessGrant and unknown fields are rejected. SaaS execution has a 300-second POST budget and a 64 MiB decoded JSON envelope limit, preserves the upstream status inside data.status, and supplies distinct local executionId and remoteExecutionId in meta. Failed or cancelled calls are never automatically replayed; remote side effects may have completed.",
      parameters: [
        {
          name: "service",
          in: "path",
          required: true,
          schema: jsonSchema.string({ description: "Provider service identifier." }),
        },
        ...namedConnectionParameters,
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: jsonSchema.object(
              {
                endpoint: jsonSchema.string({ description: "Provider-relative path beginning with /." }),
                method: jsonSchema.string({
                  description: "HTTP method: DELETE, GET, HEAD, PATCH, POST, or PUT. SaaS connections reject HEAD.",
                }),
                query: {
                  type: "object",
                  additionalProperties: true,
                  description: "Provider query parameters. Scalar values are forwarded.",
                },
                headers: {
                  type: "object",
                  additionalProperties: { type: "string" },
                  description: "Provider request headers. Hop-by-hop and auth headers are not forwarded.",
                },
                body: jsonSchema.unknown("Provider request body."),
                ...namedConnectionProperties,
              },
              {
                required: ["endpoint", "method"],
                description: "Provider proxy request.",
              },
            ),
          },
        },
      },
      responses: {
        200: jsonResponse(
          runtimeSuccessSchema(
            jsonSchema.object(
              {
                status: { type: "integer", description: "Provider HTTP response status." },
                headers: {
                  type: "object",
                  additionalProperties: { type: "string" },
                  description: "Provider response headers.",
                },
                bodyEncoding: jsonSchema.string({
                  description:
                    "Present as base64 when a local provider response is binary. SaaS proxy supports JSON/text responses and omits this field.",
                }),
                data: jsonSchema.unknown("Provider response payload."),
              },
              {
                required: ["status", "headers", "data"],
                description: "Provider proxy response.",
              },
            ),
          ),
        ),
        400: jsonResponse(runtimeFailureSchema()),
        402: jsonResponse(runtimeFailureSchema()),
        403: jsonResponse(runtimeFailureSchema()),
        404: jsonResponse(runtimeFailureSchema()),
        409: jsonResponse(runtimeFailureSchema()),
        413: jsonResponse(runtimeFailureSchema()),
        429: jsonResponse(runtimeFailureSchema()),
        500: jsonResponse(runtimeFailureSchema()),
        501: jsonResponse(runtimeFailureSchema()),
        502: jsonResponse(runtimeFailureSchema()),
        503: jsonResponse(runtimeFailureSchema()),
        504: jsonResponse(runtimeFailureSchema()),
      },
    },
  };
}

function createConnectionPath(): Record<string, unknown> {
  return {
    put: {
      tags: ["Connections"],
      summary: "Create or replace a local provider connection.",
      description:
        "The accepted auth type and credential field keys are declared by the provider catalog auth metadata. Unknown fields are rejected.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ConnectionUpsertRequest" },
          },
        },
      },
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/ConnectionSummary" }),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
    delete: {
      tags: ["Connections"],
      summary: "Disconnect a provider.",
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: jsonSchema.object({
              connectionName: jsonSchema.string("Named connection. Defaults to default."),
              revoke: {
                type: "boolean",
                default: false,
                description:
                  "Explicitly request OAuth token revocation after deleting the local credential. Omitted or false only deletes the local connection. Related connections may lose authorization depending on the provider's revocation policy.",
              },
            }),
          },
        },
      },
      responses: {
        200: jsonResponse({
          anyOf: [
            { $ref: "#/components/schemas/ConnectionSummary" },
            jsonSchema.object(
              {
                service: jsonSchema.string(),
                configured: { const: false, type: "boolean" },
                revoked: jsonSchema.stringEnum(
                  "What the disconnect did about token revocation at the provider: done (the provider accepted the revocation request), failed (it refused or could not be reached; the credential is deleted here regardless), unsupported (no supported revocation protocol, no OAuth token held, or a SaaS connection) or skipped (the request body did not set revoke: true, the default, or another connection may share the grant or Google account).",
                  ["done", "failed", "unsupported", "skipped"],
                ),
              },
              {
                required: ["service", "configured", "revoked"],
                description: "Disconnected provider summary.",
              },
            ),
          ],
        }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createOAuthAuthorizationBatchPath(preview: boolean): Record<string, unknown> {
  const strings = jsonSchema.array(jsonSchema.string());
  const fields: Record<string, JsonSchema> = {
    services: jsonSchema.array(
      jsonSchema.object({ service: jsonSchema.string(), authorizationOptionIds: strings }, { required: ["service"] }),
      { description: "Choose 1 to 32 different services. Omitted scopes use client defaults." },
    ),
    connectionName: jsonSchema.string({ description: "Defaults to default. Shared services require unused names." }),
  };
  if (preview)
    fields.sharedGroups = jsonSchema.array(strings, {
      description:
        "Compatible new Gmail, Drive and Sheets connections or all existing members of one grant. Omit for separate sign-ins.",
    });
  const selection = jsonSchema.object(fields, { required: ["services"] });
  const planId = jsonSchema.string({ description: "A single-use preview bound to this administrator session." });
  return {
    post: {
      tags: ["OAuth"],
      summary: preview
        ? "Preview combined permissions before sharing an OAuth grant."
        : "Start independent sign-ins or confirm an OAuth preview.",
      description:
        "Sign-ins run in sequence. A shared group stores one grant and all members receive the combined permissions. Revoking Google access can affect other sign-ins.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: preview
              ? selection
              : { oneOf: [selection, jsonSchema.requiredObject("Confirm the reviewed plan.", { planId })] },
          },
        },
      },
      responses: {
        200: jsonResponse(
          preview
            ? jsonSchema.requiredObject("Review the scopes requested by each sign-in.", {
                planId,
                groups: jsonSchema.array(
                  jsonSchema.requiredObject("One sign-in.", {
                    services: strings,
                    requestedScopes: strings,
                    renewal: jsonSchema.boolean({ description: "Updates an existing grant in place." }),
                  }),
                ),
              })
            : jsonSchema.requiredObject("OAuth batch authorization start response.", {
                authorizationUrl: jsonSchema.string(),
                signIns: jsonSchema.array(
                  jsonSchema.requiredObject("One sign-in.", {
                    state: jsonSchema.string({
                      description: "Reported as oauthAuthorizationId by the connections this sign-in creates.",
                    }),
                    services: strings,
                  }),
                ),
              }),
        ),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        409: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createOAuthAuthorizationPath(): Record<string, unknown> {
  return {
    post: {
      tags: ["OAuth"],
      summary: "Start provider OAuth authorization.",
      description:
        "The console may provide a connection-scoped OAuth app through clientId/clientSecret and provider-declared extra fields. The provider must be enabled through OOMOL_CONNECT_ALLOWED_CUSTOM_OAUTH and pending OAuth state requires OOMOL_CONNECT_ENCRYPTION_KEY.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: jsonSchema.object(
              {
                service: jsonSchema.string({ description: "Provider service identifier." }),
                connectionName: jsonSchema.string({
                  description: "Optional local connection name. Defaults to default.",
                }),
                clientId: jsonSchema.string({ description: "Optional connection-scoped OAuth app client id." }),
                clientSecret: jsonSchema.string({
                  description: "Optional connection-scoped OAuth app client secret.",
                }),
                requestedScopes: jsonSchema.array(jsonSchema.string(), {
                  description:
                    "OAuth request scopes replacing defaults. Required scopes are added automatically. Empty and unknown scopes are accepted.",
                }),
                redirectUri: jsonSchema.string({
                  description:
                    "Optional redirect URI registered with the connection-scoped OAuth app instead of the runtime callback. Same rules as OAuthClientConfigRequest.redirectUri.",
                }),
                authorizationOptionIds: jsonSchema.array(jsonSchema.string(), {
                  description: "Optional provider authorization option ids selected for this connection.",
                }),
                extra: {
                  type: "object",
                  additionalProperties: { type: "string" },
                  description: "Provider-declared non-secret OAuth client fields.",
                },
                secretExtra: {
                  type: "object",
                  additionalProperties: { type: "string" },
                  description: "Provider-declared secret OAuth client fields.",
                },
              },
              {
                required: ["service"],
                description: "OAuth authorization creation request.",
              },
            ),
          },
        },
      },
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            {
              service: jsonSchema.string(),
              authorizationUrl: jsonSchema.string(),
              state: jsonSchema.string(),
            },
            {
              required: ["service", "authorizationUrl", "state"],
              description: "OAuth authorization start response.",
            },
          ),
        ),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function createOAuthConfigPath(): Record<string, unknown> {
  return {
    put: {
      tags: ["OAuth"],
      summary: "Upsert local OAuth client configuration.",
      description:
        "Open-source users provide their own OAuth app. requestedScopes replaces the default scope list. Omit it to use defaults; an empty array requests only required scopes. Required scopes are added automatically and unknown scopes are sent to the provider. Additional extra fields are declared by provider catalog auth metadata. For the same clientId, omitted clientSecret and omitted secretExtra keys retain saved secrets. Explicit empty secretExtra values clear optional secrets. Changing clientId requires new secrets.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/OAuthClientConfigRequest" },
          },
        },
      },
      responses: {
        200: jsonResponse({ $ref: "#/components/schemas/OAuthClientConfigSummary" }),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        409: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
    delete: {
      tags: ["OAuth"],
      summary: "Delete local OAuth client configuration.",
      responses: {
        200: jsonResponse(
          jsonSchema.object(
            {
              service: jsonSchema.string(),
              configured: { const: false, type: "boolean" },
            },
            {
              required: ["service", "configured"],
              description: "Deleted OAuth client config summary.",
            },
          ),
        ),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        409: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

function getOperation(
  tag: string,
  summary: string,
  schema: JsonSchema,
  parameters?: unknown[],
): Record<string, unknown> {
  return {
    get: {
      tags: [tag],
      summary,
      parameters,
      responses: {
        200: jsonResponse(schema),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
}

interface RuntimeGetOperationOptions {
  data: JsonSchema;
  description?: string;
  parameters?: unknown[];
  errorStatuses?: Array<400 | 401 | 403 | 404 | 409 | 429 | 502 | 503 | 504>;
}

function runtimeGetOperation(
  tag: string,
  summary: string,
  options: RuntimeGetOperationOptions,
): Record<string, unknown> {
  const responses: Record<string, unknown> = {
    200: jsonResponse(runtimeSuccessSchema(options.data)),
  };
  for (const status of options.errorStatuses ?? []) {
    responses[String(status)] = jsonResponse(runtimeFailureSchema());
  }
  return {
    get: {
      tags: [tag],
      summary,
      description: options.description,
      parameters: options.parameters,
      responses,
    },
  };
}

function queryParameter(name: string, description: string, schema: JsonSchema = jsonSchema.string()): unknown {
  return {
    name,
    in: "query",
    required: false,
    schema,
    description,
  };
}

function actionRunBody(input: JsonSchema, description: string): Record<string, unknown> {
  return {
    required: true,
    content: {
      "application/json": {
        schema: jsonSchema.object(
          {
            input,
            redactInputPaths: redactInputPathsProperty,
            ...namedConnectionProperties,
          },
          { description },
        ),
      },
    },
  };
}

function actionRunResponses(output: JsonSchema): Record<string, unknown> {
  const failure = runtimeFailureSchema(actionFailureMetaSchema);
  return {
    200: jsonResponse(runtimeSuccessSchema(output, actionResultMetaSchema)),
    400: jsonResponse(failure, "invalid_input, action_blocked, or action_not_allowed."),
    402: jsonResponse(failure, "insufficient_credit."),
    403: jsonResponse(failure, "authorization_failed."),
    404: jsonResponse(failure, "unknown_action or connection_not_found."),
    409: jsonResponse(failure, idempotencyConflictDescription),
    413: jsonResponse(
      failure,
      "The JSON request body or provider response exceeded the runtime size limit, or the upstream answered 413.",
    ),
    429: jsonResponse(failure),
    500: jsonResponse(failure),
    501: jsonResponse(failure),
    502: jsonResponse(failure, "SaaS upstream, protocol or response size failure; execution may have completed."),
    503: jsonResponse(failure, "SaaS project credentials or execution are unavailable."),
    504: jsonResponse(failure, "SaaS execution timed out; execution may have completed."),
  };
}

function createConnectionUpsertRequestSchema(): JsonSchema {
  return jsonSchema.object(
    {
      authType: jsonSchema.string({
        description: "Connection auth type: no_auth, api_key, or custom_credential.",
      }),
      connectionName: jsonSchema.string({
        description: "Optional local connection name. Defaults to default.",
      }),
      values: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Credential values keyed by provider-declared field ids.",
      },
    },
    {
      required: ["authType"],
      description: "Connection upsert request.",
    },
  );
}

function createConcreteRunOperation(action: ActionDefinition): Record<string, unknown> {
  return {
    tags: ["Runs"],
    summary: `Execute ${action.id}.`,
    description: `${action.description} ${saasExecutionDescription}${actionIdempotencyDescription}`,
    parameters: [actionIdParameter, idempotencyKeyParameter, ...namedConnectionParameters],
    requestBody: actionRunBody(
      action.inputSchema,
      `Run creation request for ${action.id}. Omitted input is treated as {}.`,
    ),
    responses: actionRunResponses(action.outputSchema),
  };
}

function runtimeSuccessSchema(
  data: JsonSchema,
  meta: JsonSchema = { type: "object", additionalProperties: true },
): JsonSchema {
  return jsonSchema.object(
    {
      success: { const: true, type: "boolean" },
      message: { const: "OK", type: "string" },
      data,
      meta,
    },
    {
      required: ["success", "message", "data", "meta"],
      description: "Runtime success envelope.",
    },
  );
}

function runtimeFailureSchema(meta: JsonSchema = { type: "object", additionalProperties: true }): JsonSchema {
  return jsonSchema.object(
    {
      success: { const: false, type: "boolean" },
      message: jsonSchema.string({ description: "Human-readable error message." }),
      data: jsonSchema.unknown("Provider or validation error details."),
      errorCode: jsonSchema.string({ description: "Stable machine-readable error code." }),
      meta,
    },
    {
      required: ["success", "message", "data", "errorCode", "meta"],
      description: "Runtime failure envelope.",
    },
  );
}

function jsonResponse(schema: JsonSchema, description = "JSON response."): Record<string, unknown> {
  return {
    description,
    content: {
      "application/json": {
        schema,
      },
    },
  };
}

function connectionManagementPaths(): Record<string, unknown> {
  const app = jsonSchema.object("A stored connection visible to the administrator.", {
    ...runtimeConnectionProperties,
    status: jsonSchema.stringEnum("Current connection state.", ["active", "reauth_required", "error", "disconnected"]),
    providerAccountId: jsonSchema.string("The provider account identifier."),
    comment: jsonSchema.nullableString("An optional administrator note."),
  });
  const start = jsonSchema.requiredObject(
    "An OAuth authorization attempt. Poll connectionRequestId to obtain its result.",
    {
      authorizationUrl: jsonSchema.string(),
      stateHandle: jsonSchema.string(),
      connectionRequestId: jsonSchema.string(),
      status: jsonSchema.literal("initiated"),
      expiresAt: jsonSchema.string(),
    },
  );
  const request = jsonSchema.object(
    "One authorization attempt; results remain available until expiresAt plus 24 hours.",
    {
      connectionRequestId: jsonSchema.string(),
      service: jsonSchema.string(),
      status: jsonSchema.stringEnum("Authorization request status.", ["initiated", "connected", "failed", "expired"]),
      appId: jsonSchema.nullableString("The exact connection created or reconnected."),
      errorCode: jsonSchema.nullableString("Safe failure code, including request_superseded."),
      errorMessage: jsonSchema.nullableString("Safe failure message."),
      expiresAt: jsonSchema.string(),
      createdAt: jsonSchema.number(),
      updatedAt: jsonSchema.number(),
    },
  );
  const field = jsonSchema.object("One input a connection or OAuth client form asks for.", {
    key: jsonSchema.string(),
    label: jsonSchema.string(),
    inputType: jsonSchema.stringEnum("Suggested form control.", ["text", "password", "textarea", "json"]),
    required: jsonSchema.boolean(),
    secret: jsonSchema.boolean("Whether the value is stored as a secret and never returned."),
    placeholder: jsonSchema.optional(jsonSchema.string("Input placeholder.")),
    description: jsonSchema.optional(jsonSchema.string("Where the user obtains this value.")),
    location: jsonSchema.optional(
      jsonSchema.stringEnum(
        "Request object an OAuth client field is submitted in; absent for clientId and clientSecret.",
        ["extra", "secretExtra"],
      ),
    ),
    defaultValue: jsonSchema.optional(jsonSchema.string("Value applied when an OAuth client field is omitted.")),
  });
  const authorizationOption = jsonSchema.object("One selectable authorization option.", {
    id: jsonSchema.string(),
    label: jsonSchema.string(),
    description: jsonSchema.string(),
    required: jsonSchema.boolean(),
    defaultSelected: jsonSchema.boolean(),
    risk: jsonSchema.stringEnum("How much access the option grants.", ["standard", "sensitive", "destructive"]),
  });
  const setup = jsonSchema.object("Setup requirements and OAuth client state for one provider, without saved values.", {
    service: jsonSchema.string(),
    auth: jsonSchema.array(
      jsonSchema.object("One supported credential type with its form metadata.", {
        type: jsonSchema.stringEnum("Credential type.", ["no_auth", "api_key", "custom_credential", "oauth2"]),
        label: jsonSchema.optional(
          jsonSchema.string("Provider-declared display name for this auth mode, e.g. Service Account."),
        ),
        description: jsonSchema.optional(
          jsonSchema.string("Provider-declared help text describing when to use this auth mode."),
        ),
        fields: jsonSchema.optional(jsonSchema.array(field)),
        clientFields: jsonSchema.optional(jsonSchema.array(field)),
        clientSetup: jsonSchema.optional(
          jsonSchema.object("How to register the provider OAuth app.", {
            docsUrl: jsonSchema.optional(jsonSchema.string("Provider page where the OAuth app is registered.")),
            steps: jsonSchema.stringArray("Ordered setup steps."),
          }),
        ),
        supportsScopeSelection: jsonSchema.optional(
          jsonSchema.boolean("Whether the provider accepts an OAuth scope parameter."),
        ),
        scopes: jsonSchema.optional(
          jsonSchema.stringArray("Default provider scopes when no explicit selection is made."),
        ),
        requiredScopes: jsonSchema.optional(
          jsonSchema.stringArray("Scopes automatically added to OAuth requests for connection validation or renewal."),
        ),
        authorizationOptions: jsonSchema.optional(jsonSchema.array(authorizationOption)),
      }),
    ),
    oauthClient: jsonSchema.optional(
      jsonSchema.object("Default OAuth source configuration; present when the provider supports OAuth.", {
        configured: jsonSchema.boolean(),
        customClientAvailable: jsonSchema.boolean(
          "Whether connections may carry their own OAuth client; false for a SaaS default source.",
        ),
        expectedRedirectUri: jsonSchema.string(
          "Callback URL: the SaaS provider config callback for a SaaS source; otherwise the local override or runtime callback.",
        ),
        missingFields: jsonSchema.stringArray(
          "Required local client inputs absent from storage; empty for a SaaS source.",
        ),
      }),
    ),
  });
  const parameter = (name: string): unknown => ({ name, in: "path", required: true, schema: { type: "string" } });
  const paths: Record<string, unknown> = {
    "/v1/providers/{service}/setup": runtimeGetOperation(
      "Connections",
      "Describe the inputs a provider needs before it can be connected.",
      {
        data: setup,
        parameters: [parameter("service"), ...catalogLocaleParameters],
        errorStatuses: [401, 403, 404],
        description:
          "Requires administrator authentication. Lists credential fields, OAuth client inputs, scopes, registration help, the callback URL to register and the OAuth client inputs still missing. Never includes saved values.",
      },
    ),
    "/v1/connections": runtimeGetOperation("Connections", "List manageable connections.", {
      parameters: [
        queryParameter(
          "status",
          "Filter by current connection state.",
          jsonSchema.stringEnum("Connection state.", ["active", "reauth_required", "error", "disconnected"]),
        ),
      ],
      data: jsonSchema.array(app),
      errorStatuses: [401, 403],
    }),
    "/v1/connections/by-id/{appId}": runtimeGetOperation("Connections", "Get the current connection state.", {
      data: app,
      parameters: [parameter("appId")],
      errorStatuses: [401, 403, 404],
    }),
    "/v1/connection-requests/{connectionRequestId}": runtimeGetOperation(
      "Connections",
      "Get an OAuth authorization result.",
      {
        data: request,
        parameters: [parameter("connectionRequestId")],
        errorStatuses: [401, 403, 404, 409, 429, 502, 503, 504],
        description:
          "Requires the initiating management principal. An explicit valid administrator Bearer token advances SaaS authorization; cookie-only and unauthenticated local GET requests only read stored results. Console uses same-origin POST /api/oauth/connection-requests/{id}/sync with X-OpenConnector-Request: sync. A consumed callback does not remove the result. Responses use Cache-Control: private, no-store.",
      },
    ),
  };
  for (const reconnect of [false, true]) {
    const base = reconnect ? "/v1/connections/by-id/{appId}/connect" : "/v1/connections/{service}/connect";
    for (const [suffix, input, output] of [
      ["", oauthConnectionInput, start],
      ["/api-key", apiKeyConnectionInput, app],
      ["/custom-credential", customConnectionInput, app],
    ] as const) {
      paths[`${base}${suffix}`] = {
        post: {
          tags: ["Connections"],
          summary: `${reconnect ? "Reconnect" : "Create"} ${suffix || "OAuth"} connection.`,
          description:
            "Requires administrator credentials, or a scoped runtime token created with allowConnect, which is confined to its own scope (it cannot name another scope). OAuth returns an authorization request; API key and custom credentials return the saved connection synchronously.",
          parameters: [parameter(reconnect ? "appId" : "service")],
          requestBody: {
            required: Boolean(suffix),
            content: { "application/json": { schema: z.toJSONSchema(input) } },
          },
          responses: {
            200: jsonResponse(runtimeSuccessSchema(output)),
            400: jsonResponse(runtimeFailureSchema()),
            401: jsonResponse(runtimeFailureSchema()),
            403: jsonResponse(runtimeFailureSchema()),
            404: jsonResponse(runtimeFailureSchema()),
            409: jsonResponse(runtimeFailureSchema()),
            429: jsonResponse(runtimeFailureSchema()),
            502: jsonResponse(runtimeFailureSchema()),
            503: jsonResponse(runtimeFailureSchema()),
            504: jsonResponse(runtimeFailureSchema()),
          },
        },
      };
    }
  }
  paths["/api/oauth/connection-requests"] = {
    post: {
      tags: ["Connections"],
      summary: "Start an OAuth connection request from the console.",
      description:
        "Console alias for starting an OAuth connection: returns the provider authorization URL and a connection request id to poll. An appId reconnects an existing connection and must match service and connectionName. Requires administrator credentials.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: z.toJSONSchema(consoleOAuthConnectionInput),
          },
        },
      },
      responses: {
        200: jsonResponse(start),
        400: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        401: jsonResponse(runtimeFailureSchema()),
        403: jsonResponse(runtimeFailureSchema()),
        404: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        409: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        429: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        502: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        503: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
        504: jsonResponse({ $ref: "#/components/schemas/ErrorResponse" }),
      },
    },
  };
  return paths;
}
