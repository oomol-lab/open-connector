# Nextcloud for OpenConnector

Read files and folders from Nextcloud through WebDAV and OCS.

## Setup

Create a dedicated app password in Nextcloud under **Personal settings → Security**. After starting the host, create a `nextcloud` connection in the OpenConnector console with these fields.

| Field         | Value                                                                             |
| ------------- | --------------------------------------------------------------------------------- |
| `baseUrl`     | HTTPS installation URL such as `https://cloud.example.com`, without an API suffix |
| `username`    | Nextcloud user ID                                                                 |
| `appPassword` | Dedicated app password                                                            |

For a private network instance, review the host’s `OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK` setting before opting in. The switch affects outbound access across the host. Grant the account access only to files you want to expose.

## First request

Try this read on a default local installation. If you configured runtime authentication, include your bearer token.

```sh
curl -sS -X POST http://127.0.0.1:3000/v1/actions/nextcloud.get_current_user \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

Confirm the account with `get_current_user`, then call `list_directory` with `{}` to browse the root. Use `search_files` for name searches, `get_file_info` for metadata and `download_file` to create a temporary file. Supply decoded paths relative to the user’s files root. Downloads respect the host’s transfer limit.
