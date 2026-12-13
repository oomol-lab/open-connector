# Hermes Agent History for OpenConnector

Read local Hermes Agent sessions, messages and attachments from OpenConnector.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_HERMES_LOCAL=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

Run the host as the user who runs [Hermes Agent](https://github.com/NousResearch/hermes-agent). The provider expects `~/.hermes/state.db` with the Hermes sessions and messages tables, plus `~/.hermes/install_id`. It opens the database read-only. Keep the runtime restricted to clients you trust with your conversation history.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/hermes_local.get_profile \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Use `list_conversations` to page through sessions and `get_conversation` for metadata. Pass a returned `conversationId` to `list_messages` or `export_messages`. A page can include local media references. Use `download_attachment` for available files. The provider restricts attachments to supported directories under the Hermes home and rejects symbolic links.
