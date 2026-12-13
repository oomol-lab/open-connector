# WhatsApp History for OpenConnector

Read WhatsApp chat history and media using a local Baileys linked device.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_WHATSAPP_BAILEYS_LOCAL=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

This unofficial integration uses [Baileys](https://github.com/WhiskeySockets/Baileys). Keep the host stopped while pairing. In a private, interactive terminal inside the host checkout, run `node src/providers/whatsapp_baileys_local/link.ts`. Scan the QR code in WhatsApp under **Settings → Linked devices**. Wait for `authenticated` and stop the helper with Ctrl+C before starting the server. Never share the code or record the terminal.

The helper and host must use the same `OOMOL_CONNECT_DATA_DIR` (default `./data`). The `whatsapp-baileys` folder contains linked-device credentials, retained messages and cached media. Keep it private. Only use one process per session.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/whatsapp_baileys_local.get_status \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

`get_status` starts or inspects the local session. Its response omits the pairing code. Use `list_chats` and `list_messages` to browse local history, `list_changes` to follow updates and `download_attachment` for media. `request_history` asks the phone for older messages. Completeness depends on what WhatsApp delivers. The provider exposes no chat sending, read receipt or logout action.
