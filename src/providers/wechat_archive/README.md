# WeChat Archive for OpenConnector

Search exported WeChat conversations, read message context and retrieve archived attachments.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_WECHAT_ARCHIVE=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

Point `WECHAT_ARCHIVE_PATH` at a directory of received WeChat Capture exports, or use `~/WeChat-Archive`. The reader expects batch files named with a 64-character lowercase hex ID and a `.jsonl` extension at the root. Place media metadata and payloads under `attachments/`. The [synthetic fixtures](fixtures) show the record formats. This provider reads exported files and does not connect to a running WeChat client.

For WXGF image conversion, install FFmpeg and optionally set `WECHAT_IMAGE_FFMPEG` to its absolute path. `node scripts/convert-wechat-images.ts` can precompute PNGs. Generated files stay under the host data directory. Protect the archive, converted images and temporary downloads as private messages.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/wechat_archive.get_status \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Use `list_sessions` and `resolve_chat` to identify a conversation. `read_timeline`, `search_messages` and `read_message_context` return messages with available quote or forward context. Use `export_inventory` and `export_batch` for incremental imports. Contact names and unread counts depend on the export.
