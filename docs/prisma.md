# Prisma Deployment

OpenConnector can run on [Prisma Compute](https://www.prisma.io/compute) as the Linux x64
[single binary](single-binary.md), with its runtime state in a
[Prisma Postgres](https://www.prisma.io/postgres) database. The binary embeds the provider catalog,
the migrations, and the Web Console, so the folder you deploy holds two files: the binary and a
`package.json` that names the start command. Compute gives the service an HTTPS URL and suspends it
while it is idle.

Compute has no persistent disk, so the default SQLite database is not an option here. PostgreSQL
holds connections, OAuth configuration, runtime tokens, and run logs. You register provider OAuth
apps yourself.

## Prerequisites

- A [Prisma account](https://console.prisma.io).
- Node.js 22.18 or newer on the 22 line, 24.11 or newer on the 24 line, or 26, to run the Prisma CLI
  with `npx`.
- A CLI session. Run `npx prisma@latest auth login` once.

`prisma@latest` is a release candidate of Prisma 8 at the time of writing. The commands on this page
were run with `prisma` 8.0.0-rc.42 and OpenConnector v1.11.0.

## Prepare The Folder

Create an empty folder and download the Linux x64 binary into it. Compute runs on Linux x64, so use
this binary whatever your own machine is:

```bash
mkdir open-connector-prisma
cd open-connector-prisma
curl -fsSLO https://github.com/oomol-lab/open-connector/releases/latest/download/open-connector-linux-x64
curl -fsSLO https://github.com/oomol-lab/open-connector/releases/latest/download/SHA256SUMS
sha256sum --ignore-missing -c SHA256SUMS
chmod +x open-connector-linux-x64
```

Add a `package.json` next to it. The Prisma CLI reads the start command from the `start` script and
deploys into the project that has the `name`:

```json
{
  "name": "open-connector",
  "private": true,
  "scripts": {
    "start": "./open-connector-linux-x64"
  }
}
```

## Create The Project And Database

Create a project, which also links the folder to it, and a Prisma Postgres database in the same
region:

```bash
npx prisma@latest project create open-connector --region eu-central-1
npx prisma@latest postgres create open-connector --region eu-central-1
```

`postgres create` prints the connection URL once. Save it; the next two steps use it. Prisma
Postgres is PostgreSQL 17.

## Run The Migrations

PostgreSQL migrations are never applied by application startup, and the server refuses to start
until they are applied. Download the binary for your own machine from the same
[release](https://github.com/oomol-lab/open-connector/releases) into another folder and run its
`migrate` subcommand with the connection URL. Use the direct hostname for this step: in the URL that
`postgres create` printed, replace `pooled.db.prisma.io` with `db.prisma.io`. The migration runner
holds a session-level advisory lock while it works, and the pooled hostname pools connections per
transaction, so it does not keep one session for the whole run:

```bash
OOMOL_CONNECT_DATABASE_URL="postgres://USER:PASSWORD@db.prisma.io:5432/postgres?sslmode=require" \
./open-connector-darwin-arm64 migrate
```

From a checkout of this repository, `npm run runtime:migrate` with the same variable does the same.
The server itself keeps the pooled URL, which the next step stores.
Run the migrations again before you deploy a release that adds new ones.

## Set Environment Variables

Generate the three secrets and store them, with the database URL, as production variables of the
project. Given only a name, `project env add` reads the value from your shell:

```bash
export OOMOL_CONNECT_DATABASE_URL="postgres://USER:PASSWORD@pooled.db.prisma.io:5432/postgres?sslmode=require"
export OOMOL_CONNECT_ENCRYPTION_KEY=$(openssl rand -base64 32)
export OOMOL_CONNECT_ADMIN_TOKEN=$(openssl rand -base64 32)
export OOMOL_CONNECT_RUNTIME_TOKEN=$(openssl rand -base64 32)

npx prisma@latest project env add OOMOL_CONNECT_DATABASE_URL --role production
npx prisma@latest project env add OOMOL_CONNECT_ENCRYPTION_KEY --role production
npx prisma@latest project env add OOMOL_CONNECT_ADMIN_TOKEN --role production
npx prisma@latest project env add OOMOL_CONNECT_RUNTIME_TOKEN --role production
npx prisma@latest project env add OOMOL_CONNECT_DATA_DIR=/tmp/open-connector --role production
```

Prisma never shows a stored value again, so keep your own copy of all four. If
`OOMOL_CONNECT_ENCRYPTION_KEY` is lost, encrypted credentials and OAuth client configuration in the
database cannot be recovered.

`OOMOL_CONNECT_DATA_DIR` points upload staging and local transit files at `/tmp`. Compute sets
`PORT` and `HOST` itself. See [configuration.md](configuration.md) for the full environment variable
reference.

## Deploy

```bash
npx prisma@latest deploy
```

The CLI reports that the build output is the whole folder, uploads it, and prints the service URL:

```text
open-connector.web: https://<id>.fra.prisma.build
```

OAuth callback URLs and transit file URLs are built from the public origin, which is only known
now. Add it to the start script in `package.json`:

```json
{
  "name": "open-connector",
  "private": true,
  "scripts": {
    "start": "OOMOL_CONNECT_ORIGIN=https://<id>.fra.prisma.build ./open-connector-linux-x64"
  }
}
```

Deploy again. The URL stays the same:

```bash
npx prisma@latest deploy
```

## Verify The Runtime

Replace the origin with your service URL:

```bash
CONNECT_ORIGIN=https://<id>.fra.prisma.build
curl -i "$CONNECT_ORIGIN/health"
curl -i "$CONNECT_ORIGIN/api/connections"
curl -i "$CONNECT_ORIGIN/v1/providers"
```

`/health` should return `200` with `{"ok":true}`. The other two requests have no credentials and
should return `401`. Open the origin in a browser and sign in to the Web Console with the admin
token.

Run an action that needs no credentials with the runtime token:

```bash
curl -s -X POST "$CONNECT_ORIGIN/v1/actions/hackernews.get_top_stories" \
  -H "Authorization: Bearer $OOMOL_CONNECT_RUNTIME_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"input":{}}'
```

For OAuth2 providers, the callback URL is the origin followed by `/oauth/callback`. Add that exact
URL to each provider OAuth app.

Read the service logs when diagnosing startup issues:

```bash
npx prisma@latest service logs open-connector.web
```

## Updating

Download the new `open-connector-linux-x64` into the folder, run `migrate` from the binary of the
same release for your machine against the direct hostname, and run `npx prisma@latest deploy` again. The database, the
environment variables, and the URL stay as they are.

## Limits

- An idle service is suspended and resumes on the next request. In testing, the first request after
  12 idle minutes took about half a second. Runtime state is in PostgreSQL and is not affected.
- Local transit files are in `/tmp` on the instance and do not move to a new version. Set up
  [S3-compatible transit files](configuration.md#s3-compatible-transit-files) when files must
  outlive a deploy.
- Environment variables are applied when a deploy starts a new version. With `prisma` 8.0.0-rc.42, a
  deploy from an unchanged folder keeps the running version, so a variable you add or change takes
  effect with the next deploy that changes the folder, such as a new binary or an edited
  `package.json`.
