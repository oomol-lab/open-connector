# Cloudflare Deployment

OpenConnector supports Cloudflare Workers as a metadata and runtime-state deployment target. The
Worker runtime uses:

- Workers for the HTTP runtime.
- D1 for connections, OAuth config/state, runtime tokens, run logs, and Action idempotency records.
- R2 or Workers KV for temporary transit files.
- Static Assets for the Web Console.

## SaaS OAuth deployment

Set OOMOL_CONNECT_ORIGIN explicitly to the public Console origin and configure encrypted storage
before saving a project key. The SaaS callback returns to that origin's completion page; the
browser synchronization POST must carry the same origin. Reverse proxies must preserve it.
Workers do not infer trusted SaaS origin from the incoming request.

Apply D1 migrations through 0015_saas_cleanup_runtime.sql, deploy the scheduled handler and
copy the once-per-minute triggers.crons from the example configuration. Verify actual scheduled
invocations and cleanup progress after deployment; HTTP traffic does not replace cron.
See [SaaS OAuth](saas-oauth.md) and [D1 maintenance](saas-maintenance.md#offline-d1-maintenance).
The temporary reset Worker has automatic batch/retry coverage; real D1 reset remains a dedicated
test-database acceptance step, not a claim established by local test adapters.

## Prerequisites

- A Cloudflare account with Workers, D1, and either R2 or Workers KV access.
- Wrangler available through `npx wrangler`.
- Node.js 22 or newer.

## Create Local Config

Install dependencies and copy the example Wrangler config:

```bash
npm install
cp wrangler.example.jsonc wrangler.local.jsonc
```

`wrangler.local.jsonc` is ignored by git. Fill it with your Cloudflare resource IDs before remote
deployment.

## Log In With Wrangler

Skip this step if you are already logged in:

```bash
npx wrangler login
```

## Create Cloudflare Resources

Create the D1 database:

```bash
npx wrangler d1 create open-connector
```

Then choose one transit-file backend. R2 is the default and supports files larger than 25 MiB:

```bash
npx wrangler r2 bucket create open-connector-transit-files
```

Alternatively, create a Workers KV namespace for lightweight deployments that do not need files
larger than 25 MiB:

```bash
npx wrangler kv namespace create open-connector-transit-files
```

Put the returned D1 `database_id` and R2 bucket name or KV namespace `id` into
`wrangler.local.jsonc`. For KV, comment out the `r2_buckets` block, uncomment the
`kv_namespaces` block, and set `TRANSIT_FILES_BACKEND` to `"kv"` as shown in the example config.
Only one backend may use the `TRANSIT_FILES` binding. All Wrangler commands that read the Worker
config should use `--config wrangler.local.jsonc`.

## Local Worker Preview

The local Worker preview stores its D1, R2, and KV data under the ignored `.wrangler` directory.
This data is separate from the remote Cloudflare resources.

Remote secrets set with `wrangler secret put` are not available to the local preview. To test local
admin authentication and encryption of credentials, OAuth client configuration, and completed
idempotent Action responses, add separate local values to the ignored `.env` file before starting
the Worker:

```dotenv
OOMOL_CONNECT_ADMIN_TOKEN=replace-with-a-local-admin-token
OOMOL_CONNECT_ENCRYPTION_KEY=replace-with-a-local-encryption-key
```

Apply the migrations to Wrangler's local D1 state, then start the Worker:

```bash
npx wrangler d1 migrations apply open-connector --local --config wrangler.local.jsonc
npm run dev:cloudflare
```

`npm run dev:cloudflare` generates the catalog, builds the Web Console, copies catalog assets, and
runs `wrangler dev --config wrangler.local.jsonc`. The Workers and Node registries are generated
from the same provider definitions. You can [select a subset](#selecting-providers) for Workers.

Check the local Worker and open the Web Console at `http://localhost:8787`:

```bash
curl http://localhost:8787/health
```

The health endpoint should return `{"ok":true}`.

## Remote Deployment

Apply all pending migrations to the remote D1 database before the initial deployment and every
upgrade. `npm run deploy:cloudflare` does not apply D1 migrations:

```bash
npx wrangler d1 migrations apply open-connector --remote --config wrangler.local.jsonc
```

Generate two independent random values by running this command twice:

```bash
openssl rand -base64 32
```

Store the encryption key in a password manager or another external secrets vault. If it is lost or
replaced without first re-encrypting existing D1 records, encrypted credentials, OAuth client
configuration, and completed idempotent Action responses cannot be recovered. Keep the admin token
available to operators who need the Web Console or admin API.

Paste the generated values when Wrangler prompts for each secret:

```bash
npx wrangler secret put OOMOL_CONNECT_ADMIN_TOKEN --config wrangler.local.jsonc
npx wrangler secret put OOMOL_CONNECT_ENCRYPTION_KEY --config wrangler.local.jsonc
```

Deploy:

```bash
npm run deploy:cloudflare
```

`npm run deploy:cloudflare` generates the catalog, builds the Web Console, copies catalog assets,
and runs `wrangler deploy --config wrangler.local.jsonc --minify`. The copied
`wrangler.local.jsonc` already maps the built Web Console assets to the `ASSETS` binding used by
the Worker. Keep `--minify` enabled: the isolate retains the script source in memory. To check the
bundle size without publishing, run `npx wrangler deploy --dry-run --config wrangler.local.jsonc --minify`
after building the registry and assets.

Use the Worker URL printed by Wrangler to check the deployed runtime, then open the same URL in a
browser and enter the admin token to access the Web Console:

```bash
curl https://open-connector.example.workers.dev/health
```

The health endpoint should return `{"ok":true}`. Replace the example URL with the deployed Worker
URL or your custom domain.

## OAuth apps from the environment

A Worker can read the OAuth app of a provider from Wrangler secrets or variables instead of the
admin API, so a deployment does not have to send its OAuth apps again after each cold start. Set
the client id and secret for each provider, and any other value its app needs:

```bash
npx wrangler secret put OAUTH_GOOGLECALENDAR_CLIENT_ID --config wrangler.local.jsonc
npx wrangler secret put OAUTH_GOOGLECALENDAR_CLIENT_SECRET --config wrangler.local.jsonc
```

- Every name starts with `OAUTH_<SERVICE>_`, where `<SERVICE>` is the provider's service id in
  upper case with `-` written as `_`: `googlecalendar` becomes `OAUTH_GOOGLECALENDAR_*` and
  `microsoft_teams` becomes `OAUTH_MICROSOFT_TEAMS_*`. Only providers with OAuth2 auth qualify.
- `OAUTH_<SERVICE>_CLIENT_ID` and `OAUTH_<SERVICE>_CLIENT_SECRET` set the client. A public client
  (`tokenEndpointAuthMethod: "none"`) may set the client id alone.
- `OAUTH_<SERVICE>_<FIELD>` sets each client config field the provider declares
  (`auth[].clientConfigFields` in its catalog entry), `<FIELD>` being the field key in upper
  snake case: Box reads `OAUTH_BOX_PRIMARY_SIGNATURE_KEY` and `OAUTH_BOX_SECONDARY_SIGNATURE_KEY`,
  slackbot reads `OAUTH_SLACKBOT_APP_ID` and `OAUTH_SLACKBOT_SIGNING_SECRET`, and Microsoft
  providers read `OAUTH_<SERVICE>_TENANT`. A field left unset takes its catalog default, if any.
  Store secret fields with `wrangler secret put`; they are never listed.
- `OAUTH_<SERVICE>_SCOPES` requests a scope subset, comma- or space-separated (for example
  `read,write`); unset, the app requests the provider's default scopes.
- `OAUTH_<SERVICE>_REDIRECT_URI` overrides the redirect URI, which must match the one registered on
  the OAuth app; unset, the app uses the runtime callback `<OOMOL_CONNECT_ORIGIN>/oauth/callback`.
  It is validated as the admin API validates `redirectUri`.
- A blank value counts as unset. Other `OAUTH_` names, such as the `OAUTH_KV` binding, are ignored,
  except those ending in `_CLIENT_ID`, `_CLIENT_SECRET`, `_SCOPES` or `_REDIRECT_URI` (including
  `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_SCOPES` and `OAUTH_REDIRECT_URI`, which lack a
  service name) and those under the prefix of a service the environment configures.
- The Worker fails at startup, so every request fails and the Worker log names the variable, when a
  variable is set without the client id or the client id without the secret (for example
  `OAUTH_GOOGLECALENDAR_CLIENT_SECRET is required when OAUTH_GOOGLECALENDAR_CLIENT_ID is set.`),
  when a required field has no default and no value, when a value fails validation, when a name
  lacks the service name, when a name under a configured service's prefix is not read for the
  service whose prefix it carries (the longest matching prefix of any OAuth2 service names it, so
  `OAUTH_OUTLOOK_CALENDAR_TENNANT` is blamed on `outlook_calendar`, even if only `outlook` is
  configured), or when a name maps to no OAuth2 provider or could be read two ways. A name that
  maps to no provider stays fatal after an upgrade too, so remove the variables of a provider
  before deploying a catalog that renames or drops it.

The environment is the whole source of truth for a service set this way: a config stored earlier
through the admin API is not merged, so set every field the app needs, such as the Box signature
keys that turn on Box webhook signature verification. `GET /api/oauth/configs` lists the app as
configured with `configSource: "environment"`, its client id and its non-secret fields, never a
secret, and `PUT` and `DELETE /api/oauth/configs/<service>` answer
`409 oauth_client_config_from_environment`. The console still offers Edit and Delete for such an
app, and both fail with that 409; change the variables instead. The stored config stays in D1
unused, and is used again once the variables are removed. Services without these variables
behave as before: their app is managed through the admin API, a stored config is listed with
`configSource: "stored"` and a service with no config with `configSource: null`. A connection
request can still supply provider fields for its own connection. Connection-scoped OAuth apps
(`OOMOL_CONNECT_ALLOWED_CUSTOM_OAUTH`) still take precedence over the deployment app for their own
connections. New connections using an environment app keep their connection-specific fields. Rotating
its client secret under the same client id takes effect for token refresh and revocation. If the client id
changes, authorize those connections again. The Node runtime does not read these variables.

## ChatGPT-compatible MCP OAuth

To enable OAuth for clients that cannot supply an Authorization header, create a dedicated Workers KV namespace and bind it as `OAUTH_KV`:

```bash
npx wrangler kv namespace create open-connector-oauth --binding OAUTH_KV
```

Add the returned namespace ID to `kv_namespaces` in `wrangler.local.jsonc`. Keep your existing administrator token and encryption key, and set `OOMOL_CONNECT_ORIGIN` to the gateway's canonical public origin. The example configuration includes the required `global_fetch_strictly_public` flag and routes `/.well-known/*` to the Worker before static assets. OAuth stays disabled without the `OAUTH_KV` binding.

Use the public `/mcp` URL with OAuth authentication in ChatGPT. Discovery, CIMD, dynamic client registration, S256 PKCE, rotating refresh tokens, and token revocation are provided by `@cloudflare/workers-oauth-provider`. The authorization page requires explicit consent and the administrator token. It grants Action execution through connected accounts, including write Actions, subject to deployment policies; it grants neither administrator access nor raw proxy or trigger access. The administrator token is never issued to the client.

Each approval creates a separate `MCP OAuth • <client name>` API Key. Delete that key in the console to immediately revoke access and refresh. OAuth access tokens expire after one hour and grants after 30 days; expired or superseded grants may leave inactive keys in the console, which can be deleted. Existing runtime tokens continue to work. With OAuth enabled, runtime endpoints remain authenticated even before the first key is created or after the last key is deleted.

Run `python3 scripts/test-mcp-oauth.py` against a running Worker to verify discovery, browser-bound consent, PKCE, audience validation, replay rejection, refresh, revocation, permission isolation, and legacy token compatibility. Set `MCP_TEST_ORIGIN` and provide `MCP_TEST_ADMIN_TOKEN` or `MCP_TEST_ADMIN_TOKEN_FILE`; for localhost only, the default test token is `test-admin-token`. The suite creates temporary test API Keys and revokes them on exit. It never follows the client callback or accesses a ChatGPT account. Browser tests should also verify a real form submission and callback: request-origin and Content Security Policy behavior cannot be proven by an HTTP client alone.

## Runtime Behavior

The Cloudflare runtime serves catalog metadata, `/api` and `/v1` metadata endpoints, connections,
runtime tokens, OAuth config/state, transit files backed by the configured R2 bucket or KV
namespace, and the generated provider Action executor registry.

Configure an R2 lifecycle rule for the transit bucket if you want unread expired transit files
cleaned up automatically. Workers KV applies the configured TTL when each file is written and
deletes it automatically. KV clamps `OOMOL_CONNECT_TRANSIT_FILE_TTL_SECONDS` to a minimum of 60
seconds and `OOMOL_CONNECT_TRANSIT_FILE_MAX_BYTES` to a maximum of 25 MiB.

## Provider runtime compatibility

The default Worker includes the same built-in services and Action IDs as Node.js (including
Docker) and the Bun binary. Keep the compatibility date and flags from
[`wrangler.example.jsonc`](../wrangler.example.jsonc). No separate protocol relay is required.

| Provider                                                             | Node.js / Bun                | Cloudflare Workers                                                                                                                                                                     |
| -------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `netease_mail`, `netease_enterprise_mail`, `qq_mail`, `generic_imap` | IMAP and SMTP                | IMAP uses TLS on 993. SMTP uses implicit TLS on 465 (994 for NetEase Enterprise Mail). Generic IMAP requires STARTTLS on any other SMTP port, such as 587.                             |
| `bilibili`                                                           | Signed API and video uploads | The same signing and upload flow. Videos over 100 MiB are sent to Bilibili in 10 MiB parts.                                                                                            |
| `weixin_bot`                                                         | iLink messaging and media    | The same messaging and media Actions. Pair locally with `node examples/weixin-bot-login.ts`, then configure the resulting bot token and account ID in the Worker.                      |
| `sftp`                                                               | `ssh2-sftp-client`           | A Workers-compatible SSH client connects directly to a public SFTP server. Both transports check the server fingerprint and use exclusive file creation unless overwrite is requested. |
| `aliyun_oss`                                                         | Node.js OSS SDK              | Uses the same SDK's signing and XML handling without the browser bundle's dependency on `window`.                                                                                      |

[Outbound TCP restrictions](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/#considerations)
apply to mail and SFTP. Workers block port 25 by default and cannot connect directly to private
or Cloudflare IP addresses. A server may also refuse connections from Cloudflare egress IPs.
Use a publicly trusted certificate for mail. Enabling `OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK`
does not make a private host reachable from the Worker.

For `generic_imap`, the connector pins the validated IP address and passes the original hostname
to `node:tls` for certificate verification. Some Workers runtimes may reject the underlying
[`startTls` hostname option](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/#socketoptions).
Test the connection on your target deployment. If the runtime rejects the upgrade, the connector
fails closed; use Node.js for that mailbox.

Use R2 for large files. Streaming reduces buffering but does not override the configured transit
limit, the incoming HTTP request limit or the [Worker's CPU, memory and subrequest limits](https://developers.cloudflare.com/workers/platform/limits/).
The [temporary filesystem](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/) used
for mail attachments counts against memory. Allow enough CPU for SSH and media processing.

To check a build locally, run `npm test -- src/server/worker-providers.test.ts` and
`npm run test:probe -- src/server/worker-providers.probe.ts` with OpenSSL available. The probe
loads the selected executor modules in workerd and checks their Action IDs against the catalog.
It uses local mail and SSH servers and simulated HTTP responses, not live provider accounts.

## Selecting providers

By default the Worker bundles every built-in provider. esbuild bundles each provider the registry can import,
so a deployment that needs only a few providers still ships all of them: a larger script, a source map that can exceed
Cloudflare's upload limit, and slower cold starts. Set `OPENCONNECTOR_PROVIDERS` to a comma-separated list of provider
ids to build only those:

```bash
OPENCONNECTOR_PROVIDERS=googlecalendar,hubspot,salesforce npm run deploy:cloudflare
```

It is a build-time variable, read by `scripts/generate-provider-registry.ts` and `scripts/copy-catalog-assets.ts`, so
set it in the environment of `npm run deploy:cloudflare` or `npm run dev:cloudflare`, not as a Worker variable in
`wrangler.local.jsonc`. The Workers provider registry and the catalog assets then hold only the listed providers.
Entries are trimmed, and empty or repeated entries are ignored. Leaving the variable unset, empty or whitespace-only
builds every provider, as before. The Node registry and `catalog/apps` always keep every provider, but an invalid
value in the shell also stops Node-side commands that regenerate (`npm install`, `npm start`, `npm test`), so set it only
for the Workers build.

The other bundled provider ids stay reserved, so a custom provider still cannot use one. Changing the variable
regenerates the registry the next time `scripts/ensure-generated.ts` runs (on `npm install`, `npm start` and
`npm test`) and in `npm run deploy:cloudflare` and `npm run dev:cloudflare`, so those never reuse a registry built for
another selection. A bare `wrangler deploy` uses whatever was generated last, so deploy through the npm scripts.

An id that is not a bundled provider fails the build, naming each unknown id and suggesting close matches:

```text
Error: OPENCONNECTOR_PROVIDERS lists unknown providers: hubsopt (did you mean hubspot?)
```

## Custom providers

The Worker can register the same `customProviders` entries as the
[headless runtime](headless.md#custom-providers). The npm package has no Workers entry, so this needs a checkout of this
repository: write your own entry file next to `src/` and import `createCloudflareWorker` from it.

```ts
import { customCrm } from "./providers/custom-crm.ts";
import { createCloudflareWorker } from "./src/server/cloudflare.ts";

export default createCloudflareWorker({ customProviders: [customCrm] });
```

Point `main` in `wrangler.local.jsonc` at that file. `createCloudflareWorker()` with no options is the stock Worker.
Use Web APIs or [supported Node.js APIs](https://developers.cloudflare.com/workers/runtime-apis/nodejs/).
Avoid native add-ons, browser-only globals and import-only stubs. `createCloudflareWorker` throws when a
definition is invalid or its `service` id is repeated or reserved by a built-in provider, even one excluded
from the Worker build.

## Response Compression

Cloudflare negotiates and applies response compression on egress, so the Worker leaves compression
to the edge instead of running it in the application. Workers build responses with `encodeBody` set
to `"automatic"`, which means the runtime encodes the body itself to satisfy the `Content-Encoding`
header; a body the application had already compressed would be encoded a second time and arrive
undecodable. Node deployments have no edge in front of them and keep compressing in the application.

[Cloudflare's default compressible content types][cf-compression] include `application/json`, so
eligible `/api` and `/v1` metadata responses are compressed for clients that advertise support.
Eligibility also requires a `200` status and a body of at least 48 bytes for gzip or 50 bytes for
Brotli and Zstandard, so the smallest responses stay uncompressed whatever their content type. The
list has `text/x-markdown` but not `text/markdown`, which `/api/actions/:actionId/agent.md` returns,
so agent guides are served uncompressed. They are small — around 1.5 KiB for a typical action and
20 KiB for the largest one in the catalog — so this is usually not worth acting on. Add a
Compression Rule matching `text/markdown` if your deployment serves agent guides heavily.

[cf-compression]: https://developers.cloudflare.com/speed/optimization/content/compression/

## Configuration

Cloudflare uses the same environment variable names for origin, auth tokens, action policy, transit
file limits, and credential encryption. `PORT`, `HOST`, `OOMOL_CONNECT_DATA_DIR`,
`OOMOL_CONNECT_CATALOG_LAZY_SCHEMAS`, and `OOMOL_CONNECT_CATALOG_SCHEMA_CACHE_FILES` are local
Node-only settings on Workers.

Connections that supply their own CA certificate, such as a [Kubernetes](configuration.md#kubernetes)
cluster or an [Argo CD](configuration.md#argo-cd) server with a private certificate authority, need a
Node runtime: Workers cannot supply a custom trust store, so those requests fail with a clear error.

See [configuration.md](configuration.md) for all runtime environment variables.
