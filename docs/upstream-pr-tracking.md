# Upstream PR tracking

M6-09 governance record for the `cognifyi/open-connector` fork of
[`oomol-lab/open-connector`](https://github.com/oomol-lab/open-connector).
It records where the fork stands relative to upstream, which divergences are
upstreamable, and the rules that keep the fork rebaseable and license-clean.

Source of truth for the per-area diff is `fork/PATCHES.md`; fork remotes,
CI, and deployment placement are defined in `fork/FORK.md`. Patch-layer
rules live in `patches/README.md`. This document adds the tracking discipline
on top of those files: counts, upstreamability, and merge/rebase governance.

## Divergence snapshot

Measured 2026-11-29 (`upstream/main` vs this fork's `HEAD`):

- Behind upstream: **85** commits (`HEAD..upstream/main`, i.e. behind 85).
- Ahead of upstream: **35** commits (`upstream/main..HEAD`), covering OC-1
  (tenant schema/boundary), OC-2 (grant envelope/enforcement), OC-3 (run
  audit), OC-4 (security baseline), OC-5 (Hub grant contract), plus M6-09
  close-out work (shared/ACL connections, key-rotation drill, audit export,
  grant-parity matrix).

Reproduce with:

```sh
git fetch upstream
git rev-list --count HEAD..upstream/main
git rev-list --count upstream/main..HEAD
```

The gap is structural, not just lag: upstream is single-tenant while the fork
carries `tenant_id`/`subject` columns, tenant-scoped stores, and a Hub grant
contract. That is why blind merges and blind rebases are forbidden (see
below); the fork advances incrementally on its own tenant model and proposes
generic pieces upstream one PR at a time.

## Upstream-first policy

- Generic improvements go to `oomol-lab/open-connector` as PRs first. Only
  what upstream rejects, or what is Pazity-specific, stays fork-only.
- Each fork area in `fork/PATCHES.md` carries an upstreamability note. When a
  note says "upstreamable", the corresponding change should be shaped as an
  independent upstream PR (no tenant coupling, upstream migrations/tests
  intact). When it says "fork-only", the change stays here and must keep the
  fork surface in new directories (`src/tenant/`, `src/grant/`) instead of
  scattering conditionals through upstream files.
- Prior M6-09 architecture is preserved through this policy: connection
  sharing stays single-tenant with explicit `ConnectionShareGrant` records;
  key rotation stays instance-level and tenant-agnostic; audit export stays a
  Hub-consumable snake_case record set with no token fields; Hub/open-connector
  grant parity stays a JSON-matrix contract. None of these are renegotiated in
  an upstream PR without updating the corresponding module and its tests.

## Per-patch upstreamability

`fork/PATCHES.md` is authoritative; this table is the M6-09 index into it.

| Fork area | Upstreamability | Notes |
| --- | --- | --- |
| Runtime token envelope (`expires_at`/`run_id`/`audience_json`, `resolveToken` expiry rejection) | Upstreamable | Generic TTL/run binding; propose without tenant columns. |
| Expiration sweep (`deleteExpired`), disconnect cascade (`onDisconnected` revoke/prune) | Upstreamable | Generic lifecycle; keep tenant predicates fork-side. |
| `REQUIRE_EXPLICIT_POLICY` default-deny flag | Upstreamable | Flag-only; upstream decides its default. |
| Per-(tenant,token) 429 limiter on `/v1`+`/mcp` | Upstreamable in generic form | Upstream PR carries the limiter; per-tenant buckets stay fork-side until upstream has tenancy. |
| Encryption fail-fast default | Upstreamable as a default change | Fork keeps the strict default; upstream PR must argue the migration path. |
| Runs audit columns + NDJSON export (`run_id`/`trace_id`/`grant_id`/`connection_id`) | Upstreamable | Export shape is Hub-consumable snake_case with no tokens; tenant join keys stay fork-side. |
| `oc:*` scope-to-policy compile | Partially upstreamable | Syntax mapping is fork contract (C16/Hub); generic compile plumbing can go upstream. |
| `tenant_id`/`subject`/`status`/`visibility` columns + tenant-scoped PKs (migrations 0023/0024) | Fork-only | Upstream is single-tenant. |
| `src/tenant/` grammar, `tenant-scope.ts`, scoped stores, `forTenant`/`forInstance` views | Fork-only | Explicit-scope model has no upstream counterpart. |
| Request boundary (`readTenantId`/`readSubject`, `services.forTenant`, per-request `ScopedServices`) | Fork-only | Depends on tenant columns. |
| Tenant isolation suites (`tenant-isolation.test.ts`, `tenant-scope.cases.ts`) | Fork-only | Covers fork-only behavior. |
| C16 grant-to-`TokenPolicy` compile + parity matrix (`src/grant/`, `hub-grant-matrix.json`) | Fork-side contract | Upstream PR only if/when upstream adopts the Hub grant shape. |
| Verified-JWT to tenant-bound grant (`runtime-jwt.ts` org-claim binding) | Fork-only | Tenant binding has no upstream consumer. |
| `fork/` directory, `publish-ghcr.yml` (amd64 image to `ghcr.io/cognifyi/open-connector`) | Fork-only infra | Publishing infra, never proposed upstream. |

When a row is upstreamed, update `fork/PATCHES.md` (status `upstreamed` plus
the upstream PR link) and drop the corresponding fork diff at the next
rebase. When a row is rejected, record the reason in `fork/PATCHES.md` so the
next rebase does not relitigate it.

## No blind merge/rebase

- Never merge or rebase `upstream/main` without first refreshing this
  document and `fork/PATCHES.md`: confirm the behind/ahead counts, confirm
  every active row still applies, and confirm new upstream commits do not
  collide with tenant-scoped PKs, scoped stores, or the grant envelope.
- Sync cadence is quarterly, or sooner when an upstream PR the fork depends
  on lands (`fork/FORK.md`). Each sync is a reviewed change: rebase diff
  surface auditable row by row, CI (`ci.yml`: lint, typecheck, format, tests)
  green, no `src/` ownership rules weakened.
- Rollback for a bad sync is the pinned upstream tag plus a patch-layer
  revert, with the Hub falling back to `ComposioProvider` and open-connector
  kept read-only. The patch layer stays minimal so that rollback is a revert,
  not a rewrite.

## LICENSE/NOTICE retention

- `LICENSE.txt` (OpenConnector License: modified Apache-2.0 with the hosted
  connector-service condition), `LICENSE-APACHE-2.0.txt`, and `NOTICE.md` must
  survive every rebase, PR, and patch unchanged unless OOMOL itself changes
  them. Releases up to and including v1.9.4 remain under unmodified
  Apache-2.0; later versions carry the additional conditions.
- Every patch and every upstream PR derived from the fork must retain
  copyright/license notices and must not strip third-party rights attributions
  (`NOTICE.md`: provider/app names, trademarks, and brand assets belong to
  their owners; references are identification/interoperability only).
- Automated review or rebase tooling that drops or rewrites these files is a
  blocking defect, not a formatting nit.

## No standalone hosted service

`LICENSE.txt` condition 1a forbids providing OpenConnector, modified or not,
to third parties as a hosted or managed service whose primary value is
OpenConnector's functionality (connector gateway, integration platform, API
for connecting accounts and running Actions) without OOMOL's written
authorization. Embedding it in a product whose primary value lies elsewhere
is not a hosted service under that condition.

For M6-09 this means:

- This repository does not add a separately hosted, externally reachable
  connector service. Open-connector remains a private `ConnectionProvider`
  behind the Hub; agents and CLIs never connect directly or hold an admin
  token.
- No deployment manifest in this repo may stand up such a service. Cluster
  deployment lives in `cog-deploy` (`services/open-connector/`); here only
  the image and the upstream Helm chart under `deploy/helm/` exist, overlaid
  by cog-deploy.
- Hub C15/C16/tenant/policy facades, a Composio provider, and any
  default-switch promotion of open-connector are out of scope for M6-09
  (evaluation only after M6).

## Maintenance

- Update the divergence snapshot (counts + date) whenever this document or
  `fork/PATCHES.md` changes for a sync or an upstream PR.
- Keep this document, `fork/PATCHES.md`, `patches/README.md`, `LICENSE.txt`,
  and `NOTICE.md` in the same change whenever event-verification-style
  coupled updates apply to a channel: definition, verifier, docs, and
  generated contracts move together.
