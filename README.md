<div align="center">

<img src="assets/openconnector-readme-banner.png" alt="OpenConnector - Connect Once. Use Everywhere." width="100%" />

[English](README.md) | [简体中文](docs/README.zh-CN.md) | [繁體中文](docs/README.zh-TW.md) | [日本語](docs/README.ja.md) | [한국어](docs/README.ko.md) | [Русский](docs/README.ru.md) | [Français](docs/README.fr.md) | [Español](docs/README.es.md)

[![License: Modified Apache-2.0](https://img.shields.io/badge/License-Modified%20Apache--2.0-blue.svg)](LICENSE.txt)
[![npm](https://img.shields.io/npm/v/@oomol-lab/open-connector.svg)](https://www.npmjs.com/package/@oomol-lab/open-connector)
![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933)
![Cloudflare compatible](https://img.shields.io/badge/Cloudflare-compatible-F38020)
![MCP](https://img.shields.io/badge/MCP-ready-111827)
![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-6BA539)

[![Providers](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fconnector.oomol.com%2Fv1%2Fcatalog&query=data.providerCount&label=Providers&color=%237d7fe9)](https://oomol.com/apps)
[![Actions](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fconnector.oomol.com%2Fv1%2Fcatalog&query=data.actionCount&label=Actions&color=%237d7fe9)](https://oomol.com/apps)

</div>

OpenConnector is an open-source connector gateway for AI agents and an alternative to Pipedream/Composio.
Connect user app accounts once, then expose a shared catalog of 1,000+ providers and 10,000+
prebuilt Actions to agents and applications.

<table>
  <tr>
    <td width="33.33%" align="center"><img src="assets/deployment-options/oomol.svg" alt="OOMOL" width="140"></td>
    <td width="33.33%" align="center"><img src="assets/deployment-options/self-hosted.svg" alt="Self-hosted" width="140"></td>
    <td width="33.33%" align="center"><img src="assets/deployment-options/more-platforms.svg" alt="More platforms" width="140"></td>
  </tr>
  <tr>
    <td width="33.33%" valign="top">Managed OAuth and hosted runtime, ready to use. No deployment or OAuth app setup.</td>
    <td width="33.33%" valign="top">Run locally or on your own infrastructure with Docker or Node.js. You manage storage and OAuth apps.</td>
    <td width="33.33%" valign="top"><strong>Cloudflare</strong>, <strong>Fly.io</strong>, <strong>RepoCloud</strong>, <strong>nibrun</strong>, <strong>NEXUS AI</strong>, <strong>Pethost</strong>, <strong>ZopDay</strong>, <strong>Weeny Cloud</strong>, <strong>Prisma</strong>, and more.</td>
  </tr>
  <tr>
    <td width="33.33%" align="center">🚀 <a href="https://oomol.com/docs/connector-saas/"><strong>OOMOL Hosted</strong></a></td>
    <td width="33.33%" align="center"><a href="https://oomol.com/docs/openconnector-self-hosting/"><strong>Self-host</strong></a></td>
    <td width="33.33%" align="center"><a href="docs/deployment-options/"><strong>More platforms</strong></a></td>
  </tr>
</table>

Use the [Connector SDK](https://github.com/oomol-lab/connector-sdk) from app code,
[oo CLI](https://github.com/oomol-lab/oo-cli) as the local-agent relay, MCP from agent hosts,
HTTP/OpenAPI from custom clients, and the Web Console for administration and debugging.

- Keep credentials, scopes, schemas, policies, and run logs inside an inspectable runtime.
- Run locally, on your own infrastructure, or through OOMOL's hosted runtime.
- Use the same provider ids, Action ids, schemas, and contracts across open-source and commercial
  SaaS deployments.

## What It Provides

- A working connector catalog across products such as GitHub, Gmail, Notion, BigQuery, Google
  Analytics, Supabase, Airtable, Slack, and more.
- Credential handling for API keys, OAuth2, custom credentials, and no-auth providers.
- Built-in OAuth 2.1 authorization server so remote MCP clients and other agents can authenticate
  with dynamically registered clients, PKCE S256, and revocable, policy-scoped access tokens.
- Inspectable Action contracts: request/response schemas, required scopes, and lazy-loaded executor
  source.
- Runtime controls for connection identity, scopes, runtime tokens, action allow/block policies,
  temporary file transit, and redacted run logs.
- Deployment options for local Docker or Node.js with SQLite or PostgreSQL state and local or
  S3-compatible transit storage, plus OOMOL's hosted runtime. Additional managed platforms are
  listed in [deployment options](docs/deployment-options/).

## Where It Fits

OpenConnector fits products where agents need durable access to the tools users already use, without
handing provider credentials to the agent process.

- Agent products that need reusable access across work apps, developer tools, data systems,
  communication platforms, and AI services.
- Products adding agent workflows that need stable, inspectable Action contracts for user app
  access.
- Teams that want hosted auth for speed while keeping a path to private or self-hosted runtime
  control.

## Developer Tools

| Tool                                                        | Purpose                                                                                                                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Connector SDK](https://github.com/oomol-lab/connector-sdk) | Thin TypeScript HTTP client. Use `OpenConnector` for self-hosted runtimes, or `Connector` / `ProjectConnector` for OOMOL-hosted personal and SaaS end-user connections. |
| [oo CLI](https://github.com/oomol-lab/oo-cli)               | Local agent relay for connector Actions. `oo connector` can search, inspect, and run Actions against OOMOL-hosted or self-hosted OpenConnector runtimes.                |
| MCP                                                         | Expose app Actions to MCP-capable agent hosts through `http://localhost:3000/mcp`.                                                                                      |
| HTTP / OpenAPI                                              | Call `/v1/actions/*` directly or inspect the generated `/openapi.json` document.                                                                                        |

Endpoint details, response envelopes, auth headers, MCP tools, and Action guide examples are in
[docs/runtime-api.md](docs/runtime-api.md).

## Products Built on OpenConnector

### <img src="https://openflow.run/favicon.svg" alt="Open Flow" width="18" height="18" /> Open Flow

[Open Flow](https://openflow.run) ([GitHub](https://github.com/oomol-lab/open-flow)) adds the workflow orchestration layer on top of OpenConnector. When an agent or application needs multi-step automation—combining code, AI, branching, and human approval—Open Flow handles the workflow execution while delegating app integrations and credentials to OpenConnector.

It is a self-hostable AI workflow automation platform where coding agents like Codex and Claude Code can author flows via CLI or MCP, and teams can inspect inputs, step results, and approvals in a visual Workbench.

### <img src="https://leina.ai/favicon-32.png" alt="Leina" width="18" height="18" /> Leina

[Leina](https://leina.ai/?utm_source=github&utm_medium=referral&utm_campaign=open_connector_readme) ([open-source architecture](https://leina.ai/open-source/?utm_source=github&utm_medium=referral&utm_campaign=open_connector_readme) · [China site](https://leinabot.com/open-source/?utm_source=github&utm_medium=referral&utm_campaign=open_connector_readme)) is a ready-to-use AI assistant built on top of OpenConnector for teams that do not want to build their own agent or chat frontend.

Leina connects to 1,000+ SaaS apps and lets you customize agents with your own app connections, skills, and knowledge bases for information lookup, reporting, and daily operations across Slack, Microsoft Teams, Discord, and Telegram (plus WeCom, Feishu, and DingTalk on the [China site](https://leinabot.com/?utm_source=github&utm_medium=referral&utm_campaign=open_connector_readme)).

## Dashboard Preview

OpenConnector ships with a local Dashboard for browsing connectors, configuring credentials,
creating runtime tokens, and inspecting runtime usage.

### Connector Catalog

Use the connector catalog to see available services, search for providers, and open their Actions
and credential setup from one place.

![OpenConnector connector catalog dashboard](assets/open-console-en.jpg)

### Usage Overview

Use the Overview page after deployment to monitor runtime readiness, available providers,
executable Actions, recent failures, tool call trends, and recent calls.

![OpenConnector runtime overview dashboard](assets/overview-page-en.jpg)

Provider names and trademarks belong to their respective owners and are used only for identification
and interoperability.

## How It Works

```mermaid
flowchart LR
  Agent["AI Agent / App"] -->|"SDK / CLI / MCP / HTTP"| Gateway["OpenConnector Gateway"]
  Gateway --> Auth["Credential & OAuth Boundary"]
  Gateway --> Catalog["Provider Catalog"]
  Gateway --> Actions["Open-source Action Executors"]
  Gateway --> Policy["Tokens, Scopes, Allow/Block Policy"]
  Gateway --> Logs["Run Logs"]
  Actions --> Providers["1,000+ Providers"]
  Console["Web Console"] --> Gateway
  Cloudflare["Cloudflare Workers, D1, R2"] -. deploy .-> Gateway
```

Apps and agents discover Actions, inspect schemas and scopes, select a connection alias, and execute
through the gateway. Provider secrets stay behind the runtime boundary; agents receive the metadata,
safe account labels, and execution results needed for the run.

## Usage Paths

| Path                                                      | Best for                                                | Includes                                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open-source self-host                                     | Developers and teams that want full control             | Local Docker or Node runtime, SQLite or PostgreSQL state, local or S3-compatible transit files, MCP, HTTP, OpenAPI, and Web Console                                                                |
| [Kubernetes (Helm)](deploy/helm/open-connector/README.md) | Teams that run their own clusters                       | Hardened Helm chart with PVC-backed SQLite or PostgreSQL plus migration hooks, Ingress, autoscaling, and NetworkPolicy toggles                                                                     |
| [OOMOL](https://oomol.com/apps)                           | Teams that want users to authorize accounts immediately | OOMOL-provided OAuth apps, monthly included Connect credits, and hosted runtime infrastructure; the same provider and Action contracts keep a path open to later private or self-hosted deployment |

## Quick Start

> [!NOTE]
> This starts a self-hosted runtime. OAuth providers require OAuth client credentials from apps you
> register with those providers. To let users authorize supported providers without setting up your
> own OAuth apps, use [OOMOL-hosted connectors](https://oomol.com/apps).

Start the runtime from the published image with Docker Compose:

```bash
docker compose up
```

This pulls `ghcr.io/oomol-lab/open-connector:latest`. To build from source instead:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up --build
```

Open the local console and generated API reference:

```text
http://localhost:3000
http://localhost:3000/docs
```

Run a no-auth Action to verify the runtime:

```bash
curl -s -X POST http://localhost:3000/v1/actions/hackernews.get_top_stories \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

See [docs/quickstart.md](docs/quickstart.md) for the full local setup, first provider connection,
OAuth flow, and runtime settings.

## Connect a Provider

GitHub is the simplest credentialed example because it can use a personal access token:

```bash
curl -s -X PUT http://localhost:3000/api/connections/github \
  -H 'content-type: application/json' \
  -d '{"authType":"api_key","values":{"apiKey":"github_pat_..."}}'

curl -s -X POST http://localhost:3000/v1/actions/github.get_current_user \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

A GitHub App installation works the same way with no token to paste: store the App ID, the
installation id and the App's private key, and the runtime mints one-hour installation tokens on
demand. The connection profile identifies the installation's account; `get_current_user` requires
a personal access token or OAuth user credential. Installation repository listing supports
pagination only; omit `visibility`, `sort` and `direction`.

```bash
curl -s -X PUT http://localhost:3000/api/connections/github \
  -H 'content-type: application/json' \
  -d "{\"authType\":\"custom_credential\",\"values\":{\"appId\":\"1234567\",\"installationId\":\"87654321\",\"privateKey\":\"$(awk 'BEGIN{ORS="\\n"}1' app.private-key.pem)\"}}"
```

For OAuth2 apps, named connections, credential encryption, token refresh, and action policies, see
[docs/credentials.md](docs/credentials.md) and [docs/configuration.md](docs/configuration.md).

## Web Console

For npm-based local development, open `http://localhost:5173`; the Web Console dev server proxies
API requests to the runtime on `http://localhost:3000`. For Docker or a built Node runtime, the
console is served from `http://localhost:3000`.

The console supports provider browsing, API key and OAuth client configuration, runtime token
creation, Action schema inspection, Action debugging, recent run review, and access to the
generated OpenAPI and MCP metadata.

## PostgreSQL Runtime Storage

The Node runtime uses SQLite by default and can use PostgreSQL 15 or newer when
`OOMOL_CONNECT_DATABASE_URL` is configured. PostgreSQL migrations are explicit: run
`npm run runtime:migrate` before starting a version with pending migrations. Server startup only
checks schema readiness and never applies PostgreSQL DDL. See
[docs/configuration.md](docs/configuration.md#runtime-database) for configuration, permissions, TLS,
and multi-instance requirements. The Docker image exposes the same runner as its `migrate`
subcommand; see [docs/docker-ghcr.md](docs/docker-ghcr.md#postgresql-migrations).

## Docker Image (GHCR)

Run OpenConnector from a prebuilt image on GitHub Packages (GHCR): `ghcr.io/oomol-lab/open-connector`. Use
`latest` for the newest release, a pinned released version for production, or `tip` for the latest
`main` build.

See [docs/docker-ghcr.md](docs/docker-ghcr.md) for tags, pulling, and running.

## Documentation

- [Quickstart](docs/quickstart.md)
- [Developer tools](docs/sdk-cli.md)
- [Programmatic connection management](docs/programmatic-connections.md)
- [Connect your clients: MCP, CLI, and SDK](docs/client-onboarding.md)
- [Gmail OAuth and SDK tutorial](docs/gmail-oauth-sdk.md)
- [IMAP mailbox management and drafts](docs/imap-mail-management.md)
- [Outlook mail management](docs/outlook-mail-management.md)
- [Instagram OAuth and Actions](docs/instagram-oauth.md)
- [Outlook drafts, attachments and inbox rules](docs/outlook-composition.md)
- [Runtime API and MCP](docs/runtime-api.md)
- [Scopes: isolate tenants in one runtime](docs/scopes.md)
- [Embed the runtime](docs/headless.md) (`@oomol-lab/open-connector`)
- [Deployment options](docs/deployment-options/)
- [Fly.io deployment](docs/fly-io.md)
- [Cloudflare deployment](docs/cloudflare.md)
- [Docker image (GHCR)](docs/docker-ghcr.md)
- [Single binary](docs/single-binary.md)
- [Configuration](docs/configuration.md)
- [Credentials and OAuth](docs/credentials.md)
- [Catalog format](docs/catalog-format.md)
- [Verification language](docs/verification.md)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security](SECURITY.md)

## Development

Use Node.js 22.24.0+, 24.24.0+, or 26.15.1+ within those release lines. See the
[runtime security baseline](SECURITY.md#runtime-security-baseline) before deploying:

```bash
npm install
npm run dev
```

The local API runtime listens on `http://localhost:3000`. The Web Console dev server listens on
`http://localhost:5173` and proxies API requests to the runtime.

Before opening a pull request:

```bash
npm run fix-check
npm test
```

Provider code lives under `src/providers/<service>`. See
[CONTRIBUTING.md](CONTRIBUTING.md#adding-providers) for provider contribution rules.

## License Scope

Unless otherwise noted, the source code, scripts, generated project scaffolding, tests, and
documentation authored for this repository are licensed under the OpenConnector License, a modified
Apache License 2.0. See [LICENSE.txt](LICENSE.txt).

You may use, modify, and self-host OpenConnector for any purpose, including commercial use and
embedding it in your own products. The one added condition is that providing OpenConnector to third
parties as a hosted connector service requires a commercial license from OOMOL. Releases up to and
including v1.9.4 remain under the unmodified Apache License 2.0. See [NOTICE.md](NOTICE.md).

The license for this repository does not grant rights to third-party products,
providers, apps, APIs, trademarks, service marks, trade names, logos, icons, brand assets,
documentation, screenshots, or other copyrighted materials owned by their respective holders.

Provider and app names, metadata, links, scopes, permissions, and optional logos/icons are included
only to identify services and enable interoperability. All third-party brand and product rights
remain with their respective owners. Inclusion in this catalog does not imply endorsement,
sponsorship, partnership, certification, or verification by those owners.

If you contribute provider metadata or assets, only submit material you have the right to submit.
Prefer linking to official public assets instead of copying brand files into this repository.

## Community

Please keep issues and pull requests focused, respectful, and actionable. Participation in this
project is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Support OpenConnector

If OpenConnector is useful to you, giving it a ⭐ helps more developers discover the project.

<div align="center">

<img src="assets/star-open-connector.gif" alt="How to star OpenConnector on GitHub" width="760" />

</div>

## Contributors

Thanks to everyone who has helped build OpenConnector. Want to join them? See
[CONTRIBUTING.md](CONTRIBUTING.md).

[![OpenConnector contributors](https://contrib.rocks/image?repo=oomol-lab/open-connector)](https://github.com/oomol-lab/open-connector/graphs/contributors)

## Star History

<!-- star-history:start -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/star-history/star-history-dark.svg">
  <img alt="Star history" src="assets/star-history/star-history-light.svg">
</picture>
<!-- star-history:end -->
