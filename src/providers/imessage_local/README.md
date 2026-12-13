# iMessage History for OpenConnector

Read local Messages chats, conversation history and attachments on macOS.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_IMESSAGE_LOCAL=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

Install [imsg 0.19.0](https://github.com/openclaw/imsg/tree/v0.19.0) separately and make it available on your path. Use the following settings in the shell that will launch the host.

```sh
export IMESSAGE_LOCAL_CLI_PATH="$(command -v imsg)"
export IMESSAGE_LOCAL_DB_PATH="$HOME/Library/Messages/chat.db"
```

Choose the database explicitly and grant Full Disk Access only to the trusted process hosting the reader if macOS requires it. Anyone with access to these actions can read sensitive messages. The provider exposes no message sending action.

To include the optional CLI tests, run `IMESSAGE_TEST_CLI="$IMESSAGE_LOCAL_CLI_PATH" npx vitest run src/providers/imessage_local`. They use a synthetic database.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/imessage_local.get_status \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Check `get_status` before calling `list_chats`. Use `read_messages` for recent history or `list_messages` for pagination. `get_message` and `download_attachment` resolve specific records using the identifiers in the results.
