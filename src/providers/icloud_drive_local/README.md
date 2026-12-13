# iCloud Drive for OpenConnector

Browse, search and download files from the current macOS user’s iCloud Drive.

## Setup

This provider is disabled by default. In a single-user Node.js deployment, set `OOMOL_CONNECT_ENABLE_ICLOUD_DRIVE_LOCAL=1` in the server environment and restart the host. Only enable it for trusted callers. The provider uses a single local account or data source shared by all callers with access to its actions. Restrict runtime tokens to the actions each caller needs.

Enable iCloud Drive on the Mac running OpenConnector. Run the server as the user who owns `~/Library/Mobile Documents/com~apple~CloudDocs`. The provider uses macOS file access and the system `brctl` utility. It needs no Apple password in the host.

Only grant access to clients you trust with the contents of this drive. Downloading a cloud-only file can use network bandwidth and local disk space.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/icloud_drive_local.get_status \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Check `ready` and `hydrationAvailable`, then call `list_directory` with `{}` for the root. Pass root-relative paths to `get_file_info` and `download_file`. Use `search_files` to locate names. Downloads request a local copy of a placeholder when necessary and return a temporary host file. The provider rejects symbolic links for downloads and exposes no file edits.
