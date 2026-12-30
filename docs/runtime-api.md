# Runtime API And MCP

OpenConnector exposes provider Actions through MCP, HTTP, OpenAPI, local Action guides, and the Web
Console. This document is the detailed reference that keeps endpoint lists and protocol examples out
of the README.

## Access Surfaces

| Surface          | Endpoint                              | Use it for                                                                               |
| ---------------- | ------------------------------------- | ---------------------------------------------------------------------------------------- |
| MCP              | `POST /mcp`                           | Agent hosts that can call MCP tools.                                                     |
| MCP metadata     | `GET /mcp/tools`                      | Preview the discovery-oriented MCP tool set.                                             |
| HTTP runtime API | `/v1/*`                               | SDK-style clients, scripts, and direct Action execution.                                 |
| OpenAPI          | `GET /openapi.json`                   | API importers, reference generation, and strongly scoped one-Action specs.               |
| Action guide     | `GET /api/actions/:actionId/agent.md` | Agent-readable markdown guide for one Action.                                            |
| Web Console      | `GET /`                               | Browser workflow for browsing providers, configuring credentials, and debugging Actions. |

When runtime authentication is configured, `/v1/*` and `/mcp` callers should send a bootstrap token,
persistent runtime token, or JWT access token as:

```text
Authorization: Bearer <runtime-token-or-jwt>
```

Persistent runtime tokens carry independent Action rules, provider proxy grants, and optional
connection grants. Their `allowedProxies` list is empty by default, so a persistent token cannot call
`/v1/proxy/:service` until a provider service or `*` is explicitly granted.

`allowedConnections` belongs only to stored tokens, not to deployment or Runtime policy. Omit the
field on create, or send `[]`, for unrestricted connection access within the token's scope (an empty
list never crosses scope boundaries). Updates must send the field so a
PUT cannot drop an existing restriction. A non-empty list grants exact stable, opaque IDs returned
by the connection APIs. Omitting `connectionName` on HTTP, MCP, or proxy requests selects the
target provider's default connection, whose ID must be granted. Denied requests fail before
credential lookup with HTTP `403` / MCP `connection_not_allowed`. Runtime discovery is filtered to
granted credential connections; virtual `no_auth` connections do not require grants. Admin `GET /api/connections` and
`GET /api/actions/:actionId/agent.md` stay unfiltered. Bootstrap runtime tokens and JWTs have no
stored connection grant, so they remain unrestricted within the default (unscoped) scope.

Example: two GitHub connections (`default` and `work`) and two tokens:

```bash
curl -s -X PUT http://localhost:3000/api/connections/github \
  -H 'content-type: application/json' \
  -d '{"authType":"api_key","values":{"apiKey":"github_pat_default"}}'

curl -s -X PUT http://localhost:3000/api/connections/github \
  -H 'content-type: application/json' \
  -d '{"authType":"api_key","connectionName":"work","values":{"apiKey":"github_pat_work"}}'

curl -s -X POST http://localhost:3000/api/runtime-tokens \
  -H 'content-type: application/json' \
  -d '{"name":"unrestricted","allowedActions":[],"blockedActions":[],"allowedProxies":[]}'

curl -s -X POST http://localhost:3000/api/runtime-tokens \
  -H 'content-type: application/json' \
  -d '{"name":"work-only","allowedActions":[],"blockedActions":[],"allowedProxies":[],"allowedConnections":["<work-connection-id>"]}'
```

The unrestricted token can omit a connection name or send `work`. The work-only token succeeds only
with `x-oo-connector-alias: work`, MCP `connectionName: "work"`, or the equivalent proxy alias; an
omitted name or `default` returns `connection_not_allowed`.

To serve several tenants from one runtime, see [Scopes](scopes.md).

The Node server accepts JWT access tokens when `OOMOL_CONNECT_JWKS_URI`,
`OOMOL_CONNECT_JWT_ISSUER`, and `OOMOL_CONNECT_JWT_AUDIENCE` are configured together. JWT
authentication coexists with existing runtime tokens and does not apply to admin endpoints. See
[Configuration](configuration.md#jwt-access-tokens) for the resource-server scope and Node-only
limitations.

Admin endpoints under `/api/*`, `/docs`, and the Web Console use `OOMOL_CONNECT_ADMIN_TOKEN` when it
is configured.

## Provider Display Languages

Provider lists, details and credential setup support `?locale=en` and `?locale=zh-CN`:

- `GET /api/providers`
- `GET /api/providers/{service}`
- `GET /v1/providers`
- `GET /v1/providers/{service}/setup`

An explicit `locale` takes precedence over `Accept-Language`. Without it, the server selects a supported language from the header's weighted preferences. Simplified Chinese variants such as `zh-Hans` resolve to `zh-CN`; traditional Chinese does not resolve to simplified Chinese. Unsupported languages use English. `Content-Language` identifies the selected language, and missing translations fall back to the original text field by field.

```bash
curl 'http://localhost:3000/api/providers/tencent_meeting_mcp?locale=zh-CN'
curl 'http://localhost:3000/v1/providers/tencent_meeting_mcp/setup' \
  -H 'Accept-Language: zh-CN, en;q=0.5'
```

Only display text is localized: provider names and descriptions, credential labels, placeholders and help, OAuth option labels and registration steps. Service IDs, credential keys, category IDs, scopes, URLs, default values, action schemas and execution contracts are unchanged. `/api/providers` and its detail endpoint keep `categories` as stable strings and add `categoryDisplayNames` to translated responses. `/v1/providers` retains category objects with stable `id` and translated `displayName`.

The console requests its selected language explicitly and reloads provider metadata when the language changes. Catalog ETags represent the localized content. Header-negotiated console catalog responses use `Vary: Accept-Language` and disable CDN caching; explicit-locale URLs retain the existing catalog CDN policy. Runtime `/v1` endpoints remain `no-store`.

Chinese coverage currently includes shared generated credential labels, existing catalog categories, and provider-specific text for Tencent Meeting MCP, OpenAI, GitHub, Slack, Gmail, Google Drive, Google Calendar, Feishu, Feishu App Bot, Box, Dokploy, Airtable, Notion and Football Charts. GitHub authentication help, all Slack authorization-option labels and descriptions, and the three Google services' service-account setup text have been translated individually against their provider definitions. Brand names without a Chinese display-name translation and literal credential examples retain their original form. Another individually reviewed batch covers DeepSeek, Qwen, Baidu Qianfan, MiniMax, DingTalk Bot, DingTalk MCP, WeCom Bot, WeCom MCP, Feishu Custom Bot, Tencent Docs, Gitee and AMap. Provider-specific coverage is incremental; untranslated fields remain in their original language. Action documentation and schemas are not translated.

Each Chinese provider translation lives in `src/catalog-localization/zh-CN/<service>.ts`. The `src/catalog-localization/zh-CN.ts` catalog owns shared labels and categories and explicitly registers these translations. To add a provider translation, create its file with a typed `translation` export and register it in that catalog. `npm run generate:catalog` checks translation references against the provider definitions. Run `node scripts/check-catalog-translations.ts` to list providers without provider-specific Chinese entries. This list measures entry coverage, not whether every field of an entry has been translated.

## Git Smart HTTP

Use a local GitHub connection as an HTTPS remote with native Git. The remote URL is
`/v1/git/github/{connectionId}/{owner}/{repo}.git`. OpenConnector supplies the upstream
credentials for each request. It supports GitHub personal access tokens, OAuth and GitHub App
installations with the required repository permissions.

Create a read-only runtime token on the trusted host. Replace `<connection-id>` with the stable
ID of the local account and `acme/demo` with the exact repository path, including case.

```bash
curl -sS http://localhost:3001/api/runtime-tokens \
  -H "Authorization: Bearer $OOMOL_CONNECT_ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "demo-reader",
    "blockedActions": ["*"],
    "allowedProxies": [],
    "allowedConnections": ["<connection-id>"],
    "allowedGit": [
      {"connectionId": "<connection-id>", "repository": "acme/demo", "access": "read"}
    ]
  }'
```

Save the returned token in `GIT_CONNECT_TOKEN` on the trusted host. Pass the header only to
the gateway and keep it out of the remote URL. The example uses HTTP on loopback. Use HTTPS
when connecting over a network.

```bash
export GIT_CONNECT_HEADER="Authorization: Bearer $GIT_CONNECT_TOKEN"
git --config-env=http.http://localhost:3001/v1/git/.extraHeader=GIT_CONNECT_HEADER \
  clone 'http://localhost:3001/v1/git/github/<connection-id>/acme/demo.git'
```

For a sandbox, a trusted host relay can add the runtime token to requests for a mapped remote.
Keep both the runtime token and the upstream credential outside the sandbox.

- `read` permits `ls-remote`, clone and fetch. `write` includes read and permits push, including
  ref deletion and force pushes that GitHub allows. Use GitHub rules for branch protection.
- Each discovery and RPC request needs a matching grant. Scope and `allowedConnections` still
  apply. A repository grant covers one path. Submodules require their own grants and URL mappings.
- Missing or empty token `allowedGit` denies Git access. A wildcard proxy grant gives no Git
  access. When replacing a token policy with PUT, include the grants you want to retain.
- Actions and REST proxies have independent permissions. The example blocks all Actions because
  an empty Action allowlist leaves them unrestricted. The Git grant does not limit API access.
- The gateway streams up to 1 GiB per direction per request with a 120-second idle timeout.
  It rejects redirects. Update both the remote URL and grant after a repository rename.
  Check remote refs before retrying an interrupted push.
- SaaS and Marketplace connections, Git LFS and SSH transport are unsupported.

## Provider Triggers

Provider Triggers run through registered server operations:

- `GET /v1/providers/:service/trigger-permissions` returns provider-native permission guidance.
- `POST /v1/providers/:service/triggers/:triggerId/execute` runs `options`, `read`, `reconcile`, `receive`, or `resource`, as supported by the Trigger.

Select a connection with `x-oo-connector-app-id: <stable-connection-id>`. Actions and public proxy also accept this header. If an alias is supplied as well, both selectors must identify the same connection. An unknown ID never falls back to the default account.

Trigger policy is independent of Action and public proxy policy. Deployment and Runtime `allowedTriggers` / `blockedTriggers` accept exact Trigger IDs, `<service>.*`, and `*`. Each nonempty allowlist must match, and any block rule wins. A persistent runtime token additionally needs an explicit `allowedTriggers` grant. Its default is `[]`, including for existing tokens after migration.

A token that can only run one Trigger can be created with:

```bash
curl -s -X POST http://localhost:3001/api/runtime-tokens \
  -H "authorization: Bearer $OOMOL_CONNECT_ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"repository-trigger","allowedActions":[],"blockedActions":["*"],"allowedProxies":[],"allowedTriggers":["github.on_repo_event"],"allowedConnections":["<connection-id>"]}'
```

Trigger-only tokens can perform the provider API calls required by their registered operations without a public proxy grant. Those calls still use the provider's authenticated, SSRF-guarded transport. `allowedConnections` narrows the selected account as it does for Actions.

For Poll Triggers, send `{ "operation": "read", "config": {}, "checkpoint": null }` initially, then pass the returned business checkpoint on later reads. Use `{ "operation": "options", "config": {}, "field": "teamId" }` to read Linear configuration options. Unknown fields, caller-supplied access grants, oversized checkpoints and malformed operations are rejected.

Poll pages contain at most 100 events. Provider page sizes are capped at this limit even when a configured maximum is larger. When `hasMore` is true, continue with the returned checkpoint to drain the next page; sync tokens and high-water marks advance only after the remaining pages are consumed.

Webhook reconciliation uses:

```json
{
  "operation": "reconcile",
  "config": { "owner": "octocat", "repo": "repository", "events": ["issues"] },
  "requestKey": "flow-binding-1",
  "endpointUrl": "https://flow.example/events/callback",
  "active": true
}
```

The response contains an opaque `subscription.id`; remote hook IDs, callback secrets and provider state stay on the server. A request key belongs to one runtime token, connection, provider account and Trigger. Its active configuration and HTTPS callback are immutable. Pass that ID with the same request key, configuration and callback for later reconciliation; `active: false` cancels it. After cancellation the same key can be rebuilt with a fresh callback nonce and secret. An abandoned key requires a new binding key.

`receive` requires `subscriptionId`, HTTP `method`, string `headers` and `query`, base64 `rawBody`, and boolean `admit` / `current`. Header names are normalized. The callback's `connector_subscription` nonce must match, and the provider implementation verifies its own signature or secret. Raw bodies are limited to 64 KiB; the enclosing JSON request is limited to 160 KiB. Open Flow owns public ingress, event scheduling, business checkpoints and deduplication. Feishu shared event ingress stays in Open Flow; its Connector `resource` operation only manages native resource subscriptions and reference counts.

Shared event Source Triggers keep their provider configuration and secrets in Connector through the `sourceReference` operation: `feishu_app_bot.on_event`, `fireflies.on_meeting_ready`, `intercom.on_conversation_event`, `jira.on_issue_event`, `microsoft_teams_bot.on_activity`, `sentry.on_issue_alert`, `slackbot.on_event` and `zoom.on_recording_ready`. `create` takes a `deploymentId`, a caller-chosen `requestKey` and the provider `input`. It returns `source.reference` (`applicationId`, `sourceId`) for later `get`, `update`, `prepare`, `receive`, `resource` and `delete` calls. Repeating `create` with the same key and input returns the same Source, while different input under that key is refused with a conflict. Connector adds `kind`, `version`, `name`, `connectionId` and `teamId` itself and rejects them in `input`. Invalid input answers `invalid_input` and names each failing field. Sentry, Slack, Microsoft Teams, Intercom and Zoom deliveries arrive for a whole application, so the host passes them to `route` with the reference's `applicationId` first. `route` returns the references that accept the delivery, and the host then calls `receive` for each one. `route` needs no connection selector, but the Sources of one application can belong to different connections, and `receive` answers `trigger_not_found` for a reference the selected connection does not own. Keep each reference's connection from `create` and select that connection with `x-oo-connector-app-id` for its `receive`.

For `slackbot.on_event`, select a Slack Bot OAuth connection with `x-oo-connector-app-id` and send this `create` request:

```json
{
  "operation": "sourceReference",
  "request": {
    "action": "create",
    "deploymentId": "deployment-1",
    "requestKey": "workspace-T0123ABCD",
    "input": {
      "appId": "A0123ABCD",
      "workspaceId": "T0123ABCD",
      "signingSecret": "<Slack app Signing Secret>",
      "eventTypes": ["app_mention", "message.im", "block_actions", "view_submission"]
    }
  }
}
```

`appId` is the Slack App ID (`A…`), `workspaceId` is the installed workspace ID (`T…`) and `signingSecret` is the app's Signing Secret. `eventTypes` lists one to five of `app_mention`, `message.im`, `block_actions`, `view_submission` and `view_closed`. No Slack Web API call is made: the bot user ID comes from the connection. Every Source of one Slack app shares one application and must use the same Signing Secret. `update` takes `reference`, `expectedRevision` and `input` with `eventTypes` and an optional replacement `signingSecret`. Replacing the secret clears readiness until the next `url_verification`.

The `slackbot.on_event` shared application Source serves both the Slack app's Events API Request URL and its Interactivity Request URL. Point both settings at the same callback, or at two host routes that forward to the same Source `route` and `receive` operations, and enable Interactivity in the Slack app. Interactivity requests are form bodies whose `payload` field holds JSON. They are verified with the same Signing Secret and 300-second window over the raw form bytes, then normalized as `block_actions`, `view_submission` or `view_closed` events:

- `deliveryId` is Slack's `trigger_id`. `view_closed` has none, so its `deliveryId` is `view_closed:<view id>`. Use `deliveryId` as the deduplication key.
- Interaction outputs add `responseUrl`, `actions` (`actionId`, `blockId`, `type`, `value`, `selectedOption`, `actionTs`) and `view` (`id`, `callbackId`, `privateMetadata`, `state`, `isCleared`). `channel`, `text`, `ts` and `threadTs` come from the message that held the component and are `null` for interactions in modals or App Home. Message event payloads are unchanged and do not include the three new fields. `body` is the interaction payload without Slack's legacy verification `token`, the workflow `bot_access_token` and every interactor `secret`, whether in the top-level `interactivity` or in an interactivity value among `function_data.inputs`.
- The new event types are opt-in: list them in the Source `eventTypes` and in each consumer's `eventTypes`. Existing consumers keep receiving only the types they listed.
- When `route` returns references, answer Slack with an empty 200 response within three seconds; for `view_submission` that closes the submitted view. Interactions that no Source accepts, other interaction types and other form posts are answered by `route` with that empty 200.
- The `url_verification` challenge comes only from the Events API Request URL, and a Source becomes ready only after it has answered one.
- Interactions carry no bot authorization list and are not filtered for Slack Connect, so authorize the acting `user` before applying a decision.
- A Source belongs to one workspace. Organization-wide installations, whose interaction payloads carry `team: null`, match no Source and are acknowledged without an event.

`microsoft_teams_bot.on_activity` receives Microsoft Teams activities through a shared event Source that belongs to one Teams Bot connection. Select the connection with `x-oo-connector-app-id` and create the Source with `{ "operation": "sourceReference", "request": { "action": "create", "deploymentId": "...", "requestKey": "...", "input": { "eventTypes": ["message"] } } }`:

- `eventTypes` lists one to four of `message`, `conversationUpdate`, `messageReaction` and `invoke`. The bot's Application ID comes from the connection, and no secret is stored.
- Optional `tenantId`, a Microsoft Entra tenant ID, limits the Source to one organization. Use it when one multi-tenant bot serves several organizations, each with its own connection and Source on the same Application ID. The Source then acknowledges, without an event, every activity whose `conversation.tenantId` (or `channelData.tenant.id`) differs or is missing. The Source view shows the tenant, and a Source without one accepts every tenant. The connection's `tenantId` credential field cannot fill this in: it is the token authority, which is `botframework.com` for a multi-tenant bot, so pass the organization's tenant explicitly.
- Every Source of one bot shares one application, derived from the bot's Application ID, because an Azure Bot has a single messaging endpoint. Set that endpoint to the application's callback URL. Forward each activity request's raw body and headers, including its own `Authorization`, to the `route` operation with the Source reference's `applicationId`. Then call `receive` for each reference it returns, selecting the connection that created that Source. With one connection per organization, each reference belongs to a different connection. When `route` returns no reference it returns the acknowledgement for Bot Framework, including for activity types no Source subscribes to. Deleting a Source that was never confirmed, by `requestKey` alone, also needs the bot's `appId`.
- Every activity is verified with its Bot Framework token, using the same rules as `POST /v1/providers/microsoft_teams_bot/events/verify`. A token for another bot or an unverifiable token answers 401. Unreachable signing keys answer as a temporary provider failure, so the host can let Bot Framework retry.
- The Source is ready as soon as it exists. Its `verifiedAt` records the first verified activity.
- Other activity types, activities from other channels such as Web Chat, and types the Source does not subscribe to are acknowledged with 200 and no event. Answer Bot Framework with 200 for delivered events too. An `invoke` that expects a response body, such as an Adaptive Card action, needs that body from the host.
- Consumers filter by `eventTypes`, optional `conversationIds` and optional `tenantId`. A channel ID also matches the channel's threads, whose conversation IDs add `;messageid=<root message>`.
- Outputs:
  - `event` is the activity type, and `deliveryId` is the JSON array `[conversation.id, activityId]`. Bot Framework retries keep both, so `deliveryId` is the deduplication key.
  - `text` removes the bot's own `<at>` mention and unwraps the other mentions, while `rawText` keeps the original.
  - `mentions` lists `id`, `name` and `isBot` for each mention entity.
  - `from`, `conversation` (`id`, `conversationType`, `tenantId`), `channelData`, `replyToId`, `serviceUrl` and `timestamp` come from the activity, and `body` is the whole activity.
  - `name` and `value` are the activity's own fields: `name` is set on an invoke such as `adaptiveCard/action`, and `value` holds the object an Adaptive Card action submits, on an invoke or on an `Action.Submit` message. Each is `null` when the activity has none, and `value` is also `null` when it is not an object; `body` keeps the original.
- To answer in the same thread, call `microsoft_teams_bot.reply_to_message` with `serviceUrl`, `conversationId` set to `conversation.id` and `activityId`.
- Cards:
  - `send_message`, `reply_to_message` and `update_message` take `attachments`, cards such as `{ "contentType": "application/vnd.microsoft.card.adaptive", "content": <card JSON> }`, and `attachmentLayout` (`list` or `carousel`).
  - Teams splits a message with both text and cards into separate messages and returns an ID for only one, so put any text inside a card that will be updated.
  - A click on `Action.Execute` arrives as an `invoke` activity named `adaptiveCard/action`, and the host answers it with an invoke response. A click on `Action.Submit` arrives as a `message` activity whose `value` holds the card data. `Action.OpenUrl` opens the link and sends the bot nothing.
  - `update_message` replaces the whole message, so a card with buttons can be swapped for one without, using the delivered `conversation.id` and the card's activity ID.
- `microsoft_teams_bot.list_team_channels` lists a team's channels for a channel picker. Learn the team ID from `channelData.team.id`, for example on the `conversationUpdate` Teams sends when the bot is added to a team: the Bot Connector cannot list the teams a bot is in.

The Trigger runner reaches the provider through the connection's proxy, which targets the connection's default service URL. Source operations make no Bot Connector call.

Stateful `reconcile`, `receive`, and `resource` operations require a persistent runtime token. Bootstrap environment tokens, JWT verification and unauthenticated development mode can use policy-permitted `options` / `read`; they do not provide a durable subscription owner. Triggers currently require native local connections. SaaS and Marketplace connections return `trigger_source_not_supported` without attempting a local fallback.

Administrators can inspect `/api/trigger-subscriptions`, cancel with `POST /api/trigger-subscriptions/:id/cancel`, or explicitly stop automatic cleanup with `POST /api/trigger-subscriptions/:id/abandon`. Subscription IDs must be URL-encoded. Abandonment retains the original ownership and uncleaned remote-resource record; it does not claim the provider resource was deleted. Clean the remote resource manually if automatic deletion cannot recover.

Node maintenance runs in the runtime and stops on `close()`. Workers invoke bounded maintenance batches from the configured scheduled handler. Maintenance checks current token, deployment and Runtime grants, and retries deletion after revocation; normal active subscription reconciliation remains the Open Flow scheduler's responsibility. SQLite, PostgreSQL and D1 share encrypted subscription state and SQL leases. A stale lease cannot commit state. Apply PostgreSQL migrations before starting the runtime.

Disconnecting or replacing a connection with active or deleting subscriptions is rejected. Verified same-provider-account reauthorization can restore credentials for cleanup; changing to a different or unverified account cannot take over the old resources. OAuth refresh continues through the existing refresh path. After cleanup or explicit abandonment, the connection can be disconnected.

For token rotation, first disable and publish affected Open Flow Triggers while the old token is still valid, wait for subscription and Feishu resource cleanup, and inspect subscription status. Then switch the token and explicitly rebuild bindings while preserving business checkpoints. Old subscription IDs belong to the old token. Clear Feishu resource readiness through its normal demand release and cleanup before switching. Event delivery may have a gap during rotation.

## MCP

Point MCP-capable clients at:

```text
http://localhost:3000/mcp
```

The local MCP endpoint supports stateless `POST` JSON-RPC requests with JSON responses. It does not
keep `GET` SSE streams open.

When the Node MCP OAuth 2.1 authorization server is enabled
(`OOMOL_CONNECT_OAUTH_ENABLED=true`) **and** the auth mode accepts OAuth tokens
(`OOMOL_CONNECT_OAUTH_AUTH_MODE=oauth` or `mixed`; the default `runtime_token` rejects
them), `/v1/*` and `/mcp` accept OAuth 2.1 access tokens issued by the built-in
authorization server (`mixed` keeps accepting runtime tokens alongside them). Clients can discover the
endpoints through `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-authorization-server`; see [Configuration](configuration.md) for the
`OOMOL_CONNECT_OAUTH_*` settings.

The MCP server exposes a small discovery-oriented tool set:

- `list_apps`
- `list_connections`
- `search_actions`
- `get_action_guide`
- `execute_action`

Start with `search_actions({ "query": "create issue", "service": "github" })`.
The query must be nonempty (up to 256 characters). Search returns at most 5 compact
summaries by default (`limit`: 1–20), with `id`, `description`, and `available`.
Actions denied by policy are omitted before applying the limit. Availability uses
known local execution and connection state; it does not validate credentials upstream.
Schemas are loaded only when requesting a guide or executing an action.

`list_apps` browses provider names, optionally filtered by `query`. Providers with
no policy-allowed actions are omitted. `list_connections` requires a `service` and
returns account labels, connection names, default selection, and availability.
Virtual no-auth entries are omitted because they require no account selection.
Both lists accept `limit` (default 20, maximum 50) and return a top-level
`nextCursor` beside `ok` and `data`. Pass that cursor with the same filters to read
the next page; `null` marks the end. Pages are not snapshots across catalog or
connection changes. By default, text and structured MCP content contain the same page.

The default `compatible` output mode returns complete JSON in both `content[0].text` and
`structuredContent` so text-only clients can read every result. To reduce duplicate transmission
for clients that consume `structuredContent`, explicitly set:

```bash
OOMOL_CONNECT_MCP_OUTPUT_MODE=compact npm start
```

Embedding hosts can pass `mcpOutputMode: "compact"` to `createConnectorRuntime` instead. Compact mode
keeps the complete result in `structuredContent`, including execution metadata and error details.
The text block contains a short notice on success or the error code and message on failure, with
the usual `isError` flag. This setting applies to every MCP tool on the deployment. Client names and
protocol versions do not automatically select it: MCP has no standard client capability confirming
that the host exposes structured results to its model.

Compact mode reduces duplicate payloads; it does not impose a response size limit or create
temporary result downloads. A result that exceeds the client's limit as a single copy can still
be rejected after its action has completed. Do not retry an action that changes external data just
to retrieve its output.

Use `list_connections` when choosing among accounts for a service. Both
`get_action_guide` and `execute_action` accept an optional `connectionName`:

`get_action_guide` request:

```json
{
  "actionId": "example.get_record",
  "connectionName": "secondary"
}
```

`execute_action` request:

```json
{
  "actionId": "example.get_record",
  "connectionName": "secondary",
  "input": {
    "recordId": "record-123"
  }
}
```

Omitting `connectionName` uses the `default` connection. A requested named connection must exist;
the runtime does not silently fall back to another account. Connection results expose only safe
account identity fields and never include stored credentials. Persistent tokens with a non-empty
`allowedConnections` list see only those connections in `list_connections` and related discovery;
`list_apps` contains no account identity. `get_action_guide` and `execute_action` deny ungranted credential connections before lookup.
No-auth actions remain executable without selecting a connection.

`execute_action` also accepts the optional `redactInputPaths` list described in
[Hiding Input Values in the Run Log](#hiding-input-values-in-the-run-log), with the same meaning as
over HTTP:

```json
{
  "actionId": "example.sign_in",
  "input": {
    "sensitiveData": { "x_login": "alice@example.com" }
  },
  "redactInputPaths": ["/sensitiveData/x_login"]
}
```

A list with more than 64 entries or an entry that is not a JSON Pointer returns `invalid_input`
before the action runs; a value that is not an array of strings fails the tool's input schema.

Action input validation runs before credential resolution and provider executor loading. Schema
errors return `invalid_input` without refreshing OAuth credentials. MCP validation errors include
execution and audit metadata but omit the unresolved `connection` field.

Preview MCP tool metadata:

```bash
curl -s http://localhost:3000/mcp/tools
```

## HTTP Runtime API

Runtime clients should use `/v1`. Responses use a uniform JSON envelope:

```json
{
  "success": true,
  "message": "OK",
  "data": {},
  "meta": {}
}
```

Discover Actions:

```bash
curl -s http://localhost:3000/v1/actions
curl -s "http://localhost:3000/v1/actions?service=github"
curl -s http://localhost:3000/v1/actions/github.get_current_user
```

Execute an Action:

```bash
curl -s -X POST http://localhost:3000/v1/actions/github.get_current_user \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Select a named connection with `x-oo-connector-alias`:

```bash
curl -s -X POST http://localhost:3000/v1/actions/github.get_current_user \
  -H 'x-oo-connector-alias: work' \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

The `alias` query parameter is also accepted:

```bash
curl -s -X POST "http://localhost:3000/v1/actions/github.get_current_user?alias=work" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

`alias` is the `/v1` name for a named connection. MCP tools use `connectionName` for the same
fact, and HTTP also accepts `connectionName` in the query or JSON body. The default connection is
`default`.

Persistent tokens with a non-empty `allowedConnections` list must be granted the selected stable
connection ID. Omitting the alias selects the target provider's default connection and is denied
unless that connection's ID is listed. The denial is HTTP `403` with `connection_not_allowed` and happens before
credential lookup. `/v1/apps` discovery for that token is filtered to granted credential connections.

Unknown Action ids return `404 unknown_action` on both `/v1` and MCP `execute_action` /
`get_action_guide`. Schema, idempotency-key and `redactInputPaths` failures stay `400 invalid_input`.

### OAuth Authorization Requests

Create an authorization request with `POST /v1/connections/:service/connect`, or reconnect a
saved connection with `POST /v1/connections/by-id/:appId/connect`. New connections use the
configured OAuth source; reconnecting preserves the saved connection's source. A SaaS source
uses its configured provider configuration and rejects per-request OAuth overrides.

Poll `GET /v1/connection-requests/:connectionRequestId` with the administrator Bearer token
that owns the request. For SaaS authorization, an explicit valid administrator Bearer token
allows this GET to query the remote result and commit the local connection. Cookie-only GETs
and GETs in a local installation without authentication only read the stored result. An invalid
Bearer token never falls back to a valid cookie. Poll no faster than once every two seconds and
honor `Retry-After`; transient upstream failures do not permanently fail the authorization.

The browser completion page uses authenticated
`POST /api/oauth/connection-requests/:connectionRequestId/sync` with `Content-Type: application/json`,
`X-OpenConnector-Request: sync`, and an `Origin` matching the explicitly configured public origin.
Its initial GET is read-only. An SDK flow without a browser management session completes through
Bearer polling. Authorization results and completion responses use `Cache-Control: private, no-store`.

SaaS receives only the configured HTTP(S) completion URL. The caller's final `returnUri`, including
a native application's custom scheme, stays in Connect and is returned to the browser only after
a terminal local result. URL parameters on the completion page cannot declare authorization success.
`connected` means the local connection has been committed; a late result cannot restore a deleted
connection or overwrite a newer reconnect.

If creating the remote authorization has an uncertain outcome, Connect reports
`oauth_source_result_unknown` with `data.connectionRequestId`. It does not automatically repeat
the link request. Inspect the request and resolve any unknown remote account manually before
starting a replacement authorization. Known cleanup references are saved for cleanup processing.

Project configuration, Console source selection, setup field semantics and recovery steps are
documented in [SaaS OAuth](saas-oauth.md). Console starts named configured requests through
POST /api/oauth/connection-requests; SDK clients continue using the /v1 endpoints above.

### SaaS Connection Execution

A saved SaaS connection sends action and proxy requests through its bound project and exact
provider configuration, user and account identifiers. Changing the default OAuth source does
not change existing connections. Runtime policy, connection grants and local input validation
run before remote discovery or execution. The runtime checks the selected configuration's
capabilities without removing actions from the global catalog. It does not load local provider
executors or refresh local OAuth credentials for a SaaS connection, and does not fall back to
another connection after a failure.

Execution shares one validated capability snapshot per runtime for up to 30 seconds. Concurrent
Action and proxy calls share an in-flight discovery request. Project binding and key are still read
from storage for each execution, and key rotation or a replacement binding cannot reuse the old
snapshot. Project health, provider-config reads and authorization setup fetch fresh discovery;
use the administrator provider-config refresh after changing capabilities on SaaS to update the
snapshot immediately. Otherwise capability changes can take up to 30 seconds to appear locally.

Every dispatched operation still reaches the SaaS execution endpoint for its current project,
account, configuration and permission checks. A project-key or provider/configuration rejection
invalidates the snapshot for the next call; it never replays the rejected POST. Execution rate limits and
transport failures retain a still-fresh snapshot. Cancelling one shared-discovery waiter ends only
that caller's wait; when all waiters cancel, Connect aborts discovery and discards the pending entry.

Action responses keep the usual action output in `data`. The local `meta.executionId` stays
unchanged; `meta.remoteExecutionId` identifies the SaaS execution when available and is also
stored in the action run log. Proxy responses keep the provider's `status`, `headers` and `data`
inside the normal response `data` object. An outer HTTP 200 means the proxy completed; the
provider status can still be 404 or another non-success status. SaaS proxy metadata contains
distinct local and remote execution IDs.

SaaS proxy accepts GET, POST, PUT, PATCH and DELETE, primitive query values (string, finite
number, boolean or null), string non-authentication headers, and JSON or text request bodies.
HEAD, `accessGrant`, unknown request fields, array/object query values, binary bodies and
non-finite numbers are rejected before contacting SaaS. Local `alias` and `connectionName`
selectors remain supported. Responses support JSON and UTF-8 text; explicitly unsupported
media types or charsets are rejected, and SaaS responses do not acquire a `bodyEncoding` field.

Each SaaS execution POST has a **300-second** budget covering the HTTP request and response
body, subject to earlier caller cancellation or a shorter provider/deployment timeout.
Capability discovery uses the separate 30-second management budget. The complete decoded
JSON execution response, including errors, is limited to **64 MiB**. This accommodates a
10 MiB text payload even when JSON escaping expands it to about 60 MiB; it does not promise
unlimited provider output. Management and discovery responses retain their 4 MiB limit.

Inbound JSON request bodies are bounded by default to **1 MiB** on control-plane routes, and to
**10 MiB** on Node.js (**4 MiB** on Cloudflare Workers) on `POST /v1/actions/:actionId` and
`POST /v1/proxy/:service`. Oversized bodies fail with HTTP 413 (`payload_too_large`).

Business errors such as `invalid_input`, `scope_missing`, `credential_expired`,
`insufficient_credit` and `rate_limited` keep distinct codes with sanitized messages.
Rejected project keys use `oauth_source_unauthorized`; incompatible responses use
`oauth_source_protocol_error`; oversized execution responses use `oauth_source_response_too_large`.
HTTP 429 preserves a valid `Retry-After`, including when replaying a stored idempotent action result.

Timeouts, lost responses and cancellations never automatically replay action or proxy POSTs.
A cancelled call reports `execution_cancelled`, but SaaS or the provider may already have
completed the operation. Local idempotency prevents repeat dispatch through its existing
recorded request boundary; it does not guarantee exactly-once execution across the network.

SaaS deletion is asynchronous after local removal. Scheduling, key-error pause recovery and
offline clone reset procedures are documented in [SaaS maintenance](saas-maintenance.md).

### Hiding Input Values in the Run Log

Every Action execution adds a run log entry that keeps a bounded summary of the input and the
output. The summary always hides values under keys that look sensitive, such as `password`,
`apiKey` or `token`, and values that look like bearer tokens. A caller that passes a secret under
any other key can name it with the optional `redactInputPaths` list: JSON Pointers
([RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)) into `input`.

```bash
curl -s -X POST http://localhost:3000/v1/actions/example.sign_in \
  -H 'content-type: application/json' \
  -d '{"input":{"sensitiveData":{"x_login":"alice@example.com"}},"redactInputPaths":["/sensitiveData/x_login"]}'
```

- The input summary stores `[redacted]` at every listed path, whatever the key is called. A path
  that points at an object or an array hides all of it; the empty pointer `""` hides the whole input.
- Any string in the input or output summary that contains a string found at a listed path is
  replaced by `[redacted]`, so an action that echoes its input does not put the value back into
  the log. An object key that contains such a string is replaced the same way.
- A path that points at nothing in the input is ignored.
- When the listed paths hold more than 1,024 JSON values together, or their strings hold more than
  65,536 characters together, the entry stores `[redacted]` for the whole input and output summaries
  instead.
- The action receives `input` exactly as sent and never sees `redactInputPaths`.
- The list is not part of `input`, so it does not change the `Idempotency-Key` request identity. A
  replayed response is the stored response of the first request.
- A value that is not an array of strings, that lists more than 64 paths, or that holds an entry
  that is not a JSON Pointer returns `400 invalid_input`, and the Action is not executed.
- Without the field, the run log behaves exactly as before.

The list changes only the run log entry. The HTTP response, and the response stored for an
`Idempotency-Key` replay, still carry the action output as the provider returned it.

### Idempotent Action Retries

`POST /v1/actions/:actionId` accepts an optional `Idempotency-Key` header. Without this header,
every request is executed normally. Generate a new, unpredictable key for each logical operation,
then reuse that key only when retrying the same operation:

```bash
IDEMPOTENCY_KEY=$(openssl rand -hex 16)

curl -s -X POST http://localhost:3000/v1/actions/github.get_current_user \
  -H "Idempotency-Key: $IDEMPOTENCY_KEY" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

The runtime trims leading and trailing whitespace from the key. The remaining value must be
non-empty and no longer than 255 UTF-8 bytes; invalid values return `400 invalid_input`. The key
namespace is runtime-wide rather than scoped to a bearer token, caller, or connection, so callers
should use sufficiently unique values.

When this header is present, the Action input must not exceed an object/array nesting depth of 100
levels. Deeper inputs return `400 invalid_input` before the Action is dispatched.

The request identity includes the Action id, JSON input, and effective connection. JSON object key
order does not affect the identity, and explicitly selecting the `default` connection is equivalent
to omitting the connection. Reusing a key with a different Action, input, or effective connection
returns `409 idempotency_key_conflict`.

After a request completes, retries with the same identity replay its original HTTP status and body,
including the original `executionId` when present. This applies to successful results as well as
completed Action or provider failures. Responses remain replayable for 24 hours; after that replay
window, the same key may execute the Action again.

A duplicate received while the original request is running returns
`409 idempotency_request_in_progress`. The same response is returned when execution may have
produced a provider-side effect but the runtime cannot confirm or persist the final response. The
runtime does not automatically dispatch the Action again in either case.

Idempotency provides durable duplicate suppression and response replay, but it does not guarantee
exactly-once execution by the provider. This behavior applies to the HTTP Action endpoint; MCP
`execute_action` calls do not accept an idempotency key.

## Action Guides

Each Action has a local markdown guide that includes the input schema, scopes, provider
permissions, current connection identity, and request examples:

```bash
curl -s http://localhost:3000/api/actions/github.get_current_user/agent.md
```

The HTTP request examples in the guide use the runtime's public origin (`OOMOL_CONNECT_ORIGIN`, see
[configuration.md](configuration.md)). The MCP `get_action_guide` tool returns the same guide with
an `execute_action` example instead of HTTP requests.

The Web Console also lets you copy cURL, TypeScript, and agent prompt examples for each Action.

## Transit Files

Upload a temporary transit file for Actions that accept a file reference or URL:

```bash
curl -s -X POST http://localhost:3000/api/files \
  -F "file=@./report.pdf"
```

The response includes a `fileId` and a `downloadUrl` under `/api/files/:fileId`.
For `youtube.upload_video_from_url`, pass the file ID directly instead of a local download URL:

```json
{
  "file": { "fileId": "<fileId returned by the upload>" },
  "title": "My video",
  "privacyStatus": "private"
}
```

Provide exactly one of `file` or `mediaUrl`. File references are read directly from the runtime's
transit storage and do not require private-network access. `mediaUrl` accepts public URLs only,
including when `OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK` is enabled. Video upload sources are limited
to 256 MiB; transit uploads also respect the runtime's configured transit-file limit.

The Node runtime stores transit
files under `OOMOL_CONNECT_DATA_DIR/files` by default and can use a shared S3-compatible backend;
see [configuration.md](configuration.md#s3-compatible-transit-files). Transit files are cleaned up
by age.

## Public Runtime Endpoints

- `GET /v1/health`
- `GET /v1/providers`
- `GET /v1/actions`
- `GET /v1/actions/search`
- `GET /v1/actions?service=<service>`
- `GET /v1/actions/:actionId`
- `POST /v1/actions/:actionId`
- `GET /v1/apps`
- `GET /v1/apps/services/:service`
- `GET /v1/apps/authenticated`
- `POST /v1/proxy/:service`
- [Git Smart HTTP](#git-smart-http) under `/v1/git/:service/:connectionId/:repository.git`

`GET /v1/apps/authenticated` checks the repeated `service` query values and returns the authenticated
service IDs from that candidate set. It returns an empty list when no candidates are supplied.

`POST /v1/proxy/:service` proxies one provider API request when that provider has a registered or
provider-specific local proxy executor. Providers without a proxy executor return `proxy_not_supported`.

Request body:

```json
{
  "endpoint": "/provider/path",
  "method": "GET",
  "query": { "limit": "10" },
  "headers": { "accept": "application/json" },
  "body": { "name": "example" }
}
```

`endpoint` must be a relative path beginning with `/`; absolute URLs are rejected. The runtime keeps
stored credentials local and lets the provider proxy executor apply provider-specific authentication.
Successful responses use the standard `/v1` success envelope with `data.status`, `data.headers`, and
`data.data`. On a local-provider connection, an error status returns the provider's `data.status` and
its response headers in `data.headers`, the same shape a success uses. The provider's error text is the
envelope `message`, and `data.details` is present only when the provider's error parser supplies details.
An unfollowed redirect returns neither its body nor its headers. SaaS errors carry only
`data.details.retryAfter`, and providers with a hand-written proxy executor don't return error headers yet.

Caller cancellation returns HTTP 400 with `errorCode: "execution_cancelled"`. An already cancelled
request stops before credential resolution; cancellation after dispatch does not undo provider
side effects or automatically replay the request.

Cancellation during a shared OAuth refresh ends only that caller's credential wait. The refresh
continues and persists its tokens so other callers can use the updated credential.

Most proxies run under the same 30 second per-request budget as actions, covering the upstream request
and the response body read. A provider that does not answer in time returns HTTP 500 with `errorCode`
`provider_error` and `data.status` 504. A minority of providers ship a hand-written proxy that keeps
whatever budget it sets for itself, and most of those set none. Use the provider's asynchronous job
endpoints for work that legitimately takes longer.

Deployment and runtime proxy access is controlled by `OOMOL_CONNECT_ALLOWED_PROXIES` and
`OOMOL_CONNECT_BLOCKED_PROXIES`; Action policy does not affect it. Persistent runtime tokens add an
independent `allowedProxies` grant that can only narrow those rules. The requested provider must be
allowed by every configured proxy policy layer and explicitly granted to the persistent token.
An empty token grant denies proxy access, and `OOMOL_CONNECT_BLOCKED_PROXIES="*"` disables provider
proxies entirely. Bootstrap runtime tokens and JWTs have no stored token grant, so only the
deployment and runtime proxy policy applies to them. Persistent token `allowedConnections` is
enforced on `/v1/proxy/:service` the same way as actions: omitted alias uses that provider's
default connection, a non-empty grant is an exact stable-ID allowlist, and ungranted connections
return `403 connection_not_allowed` before lookup. Pure `no_auth` proxies do not require a connection
grant.

## Local Admin Endpoints

These endpoints power the Web Console, examples, and setup scripts:

- `GET /api/providers`
- `GET /api/providers/:service`
- `GET /api/actions`
- `GET /api/actions/search`
- `GET /api/actions/:actionId`
- `GET /api/actions/:actionId/agent.md`
- `POST /api/files`
- `GET /api/files/:fileId`
- `DELETE /api/files/:fileId`
- `GET /api/connections`
- `PUT /api/connections/:service`
- `DELETE /api/connections/:service` — deletes the stored credential and, by default, leaves the grant
  standing at the provider. With `revoke: true` in the JSON body, the runtime also requests remote OAuth
  token revocation once the local delete has completed. The attempt is best effort; the answer's
  `revoked` says `done`, `failed` (the provider refused or could not be reached; the
  credential is deleted all the same), `unsupported` (no supported revocation protocol, no OAuth token held, or a
  SaaS connection) or `skipped` (the body did not ask, or another connection of the same
  [sign-in](credentials.md#connecting-several-services) remains. Only the last disconnect can request revocation).
  Revocation may also invalidate related connections. For Google, it removes the user's granted scopes
  for the project and invalidates tokens for all OAuth clients registered under that project; it is not
  limited to the selected connection or client. See [Google's token revocation documentation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
  Ordinary disconnects never request remote revocation. Request `revoke: true` only when ending the
  remote access is intended, including its effects on shared credentials and related connections.
  Revocation is best effort: a concurrent refresh in another runtime can make it fail. The runtime
  does not perform later automatic token cleanup. A `failed` result leaves remote revocation
  unconfirmed; check the provider's authorization settings when remote access must be removed.
- `GET /api/oauth/configs`
- `PUT /api/oauth/configs/:service`
- `DELETE /api/oauth/configs/:service`
- `POST /api/oauth/authorizations`
- `POST /api/oauth/authorizations/batch/preview`
- `POST /api/oauth/authorizations/batch`
- `GET /oauth/callback`
- `GET /api/runtime-tokens`
- `POST /api/runtime-tokens`
- `PUT /api/runtime-tokens/:id`
- `DELETE /api/runtime-tokens/:id`
- `GET /api/runs`
- `GET /api/runs/stats`
- `GET /api/runs/:id`
- `POST /mcp`
- `GET /mcp/tools`
- `GET /openapi.json`

`GET /api/runs` accepts `service`, `actionId`, `caller`, and `ok` filters in addition to cursor pagination.
`caller` identifies the runtime entry point (`http`, `mcp`, or `web`), not an end-user identity. Each run uses
its `executionId` as the stable run ID; `GET /api/runs/:id` returns that single redacted audit record.

`GET /api/runs/stats?days=30&timeZone=America%2FNew_York` aggregates retained runs by start date and service,
independently of the log list's 50-row default and 100-row page maximum. It accepts `days` (1–365, default 30,
including today), `timeZone` (default `UTC`), and an optional `scope` filter. It requires the same management
access as the run list. The response contains `dates` (all requested local dates, oldest first), `buckets`
(nonempty groups with `date`, `service`, `total`, `failed`, and summed `durationMs`), and `retentionLimit`.
Divide the sum of durations by the sum of counts for the average across groups. The global retention limit
(`OOMOL_CONNECT_RUN_LIMIT`, default 5,000) still applies: deleted or expired records cannot be counted.

Action execution responses include `meta.executionId`, `meta.actionId`, and `meta.auditPersisted` once execution
has started. `auditPersisted: false` means the action result is valid but its audit record could not be stored.
