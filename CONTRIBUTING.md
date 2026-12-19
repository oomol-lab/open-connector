# Contributing

Thanks for contributing to OOMOL Connect.

## Development Setup

```bash
npm install
npm test
```

## Before Opening a Pull Request

Run:

```bash
npm run fix-check
npm test -- <affected-file-or-directory>
```

Run relevant probes when changing database, native transport or subprocess
behavior. Adding a provider does not require running probes unless it changes
those shared paths. CI runs the full test suites.

## Test suites

Use `npm test -- <path>` to run the tests for a file or directory. Without a path,
`npm test` runs all `*.test.ts` files, including provider tests.

Use `npm run test:probe -- <path>` for `*.probe.ts` tests that need database
servers, native connections or child processes. Omit the path to run all probes.
Install OpenSSL before running TLS probes. Set `TEST_POSTGRES_URL` to include
PostgreSQL integration tests; PGlite tests start their own database.

Keep mocked behavior in ordinary tests and environment-dependent checks in probes.
CI runs both suites.

## Adding Providers

### Choosing where to publish

We welcome pull requests for built-in providers that connect to hosted or self-hosted
services through public APIs or standard protocols such as WebDAV, IMAP, and SFTP.
Providers that require Node.js can still fit the catalog.

Use a [custom provider](docs/headless.md#custom-providers) when an integration reads
the host user's personal files or application databases, reuses a desktop login, or
depends on a locally installed app or CLI. For example, reading a Mac's Messages
database gives every authorized caller access to the same user's messages. Custom
providers also work well for integrations specific to one organization.

Keep the provider in your application or publish it as a separate package. Register
it in the `customProviders` array when the host calls `createConnectorRuntime`.
Its actions appear alongside built-in actions and use the same access policies.
If the public provider API lacks something you need, we welcome issues and pull
requests to improve it.

#### OpenAI-compatible relays and model routers

We no longer accept pull requests that add a standalone built-in provider solely to
wrap an OpenAI-compatible API (for example, `list_models` and `create_chat_completion`
over `/models` and `/chat/completions`) for a third-party relay, reseller, proxy, or
multi-model router.

Each thin wrapper adds ongoing maintenance, review, and catalog noise without adding
new protocol capability. It can also imply endorsement of third-party services that
receive user prompts and API keys.

We may still accept a built-in provider when at least one of the following applies:

- It is a first-party model vendor or major cloud platform operating its own inference
  infrastructure.
- It exposes substantial non-OpenAI-compatible APIs or product-specific capabilities
  (for example, async media generation, fine-tuning, workflows, or platform tools)
  beyond basic model listing and chat completion pass-through.
- It is a widely adopted, established gateway or routing platform with clear community
  demand (for example, OpenRouter or LiteLLM).

To connect another OpenAI-compatible relay or self-hosted endpoint, register a
[custom provider](docs/headless.md#custom-providers) in your application instead of
submitting it to the built-in catalog. Maintainers may close relay-only provider pull
requests that do not meet these criteria. Existing built-in providers are kept for
compatibility and do not guarantee acceptance of similar new providers.

### Adding a built-in provider

Start a public JSON GET provider with the minimal scaffold:

```bash
node scripts/create-provider.ts example "Example" https://api.example.com/data
```

The command creates a provider under `src/providers/<service>/` without replacing
existing files. Supply a real public endpoint, replace `get_data` and its output
with the provider's action and schema, and add authentication when required.

Provider definitions should be source-of-truth files under `src/providers/<service>/definition.ts`.
Generated files are updated through:

```bash
npm run generate:catalog
node scripts/check-action-examples.ts
```

Generated `src/providers/registry*.generated.ts`, `src/providers/action-contracts.generated.ts`, and
`catalog/apps/*.json` files are local runtime data and are ignored by git.

If you use an agent to add providers, the optional workflow in
[.codex/skills/add-provider/SKILL.md](.codex/skills/add-provider/SKILL.md) follows the same rules.

To let a chat channel's inbound events be verified through OpenConnector, follow
[Channel Event Verification](docs/channel-event-verification.md#adding-a-channel).

## Third-Party Rights

Do not contribute third-party logos, icons, screenshots, documentation excerpts, API schemas, or
brand assets unless you have the right to do so.

Provider names, app names, trademarks, logos, and brand assets belong to their respective owners.
This project uses such references only for identification and interoperability.

## Contribution License

OpenConnector is licensed under the OpenConnector License, a modified Apache License 2.0. See
[LICENSE.txt](LICENSE.txt). By submitting a pull request, you agree to the contributor terms in
section 2 of that license: OOMOL may adjust the license to be more strict or more relaxed, and your
contribution may be used for commercial purposes, including OOMOL's hosted services.
