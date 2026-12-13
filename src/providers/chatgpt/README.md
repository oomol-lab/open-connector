# ChatGPT History for OpenConnector

Read new and updated ChatGPT conversations from a signed-in desktop account.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_CHATGPT=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

Run the host on your own Mac under the user signed in with ChatGPT. The provider reads the existing owner-only `~/.codex/auth.json` file. Session renewal uses the account service bundled in `/Applications/ChatGPT.app`. The provider depends on the desktop client and undocumented ChatGPT endpoints, so compatibility can change.

Keep the runtime private. Every authorized caller of this provider can access the same account’s conversations. Captured messages and revisions stay in an account-bound SQLite database under `~/.local/share/open-connector/chatgpt-desktop`. Never copy authentication files into either repository.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/chatgpt.get_profile \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Call `get_profile` first to initialize capture for the signed-in account. Use `list_conversations` to discover new or updated threads and pass a `conversationId` to `list_messages`. Follow the returned cursors to read further pages. `export_messages` and `download_attachment` use the host’s temporary file service.

Capture happens on request and starts when you initialize the provider. It does not perform a complete historical backfill.
