# Patch layer

Governance for the fork's patch layer: the minimal set of non-upstreamable
diffs carried on top of pinned upstream `oomol-lab/open-connector`, plus the
rules that keep that layer small, rebaseable, license-clean, and out of the
hosted-service business.

Tracking companion: `docs/upstream-pr-tracking.md` (divergence counts,
per-patch upstreamability index, sync discipline). Area ledger:
`fork/PATCHES.md` (authoritative row-by-row checklist for rebases). Fork
conventions: `fork/FORK.md` (remotes, CI, deployment placement).

## Principles

- Upstream-first: propose generic improvements to
  `oomol-lab/open-connector` before carrying them here. The patch layer
  covers only diffs upstream cannot or will not take.
- Minimal: prefer new directories (`src/tenant/`, `src/grant/`) over
  scattering conditionals through upstream files; prefer narrow, revertable
  patches over broad refactors.
- Labeled: every patch carries an upstreamability label (upstreamable,
  partially upstreamable, or fork-only) with the reason recorded in
  `fork/PATCHES.md`.
- Rebaseable: no blind merges or rebases. Each sync replays every active row,
  drops what upstreamed, and records what was dropped and why.
- License-clean and scope-clean: every patch retains `LICENSE.txt` /
  `NOTICE.md`, and no patch may add a standalone hosted service or a
  deployment manifest.

## What belongs here

- Multi-tenancy columns and scoped PKs (`tenant_id`/`subject`/`status`/
  `visibility`), tenant-scoped stores, and the explicit-scope request
  boundary — upstream is single-tenant, so these are fork-only.
- Hub-contract alignment carried fork-side: C16 grant-to-`TokenPolicy`
  compile rules, scope-to-policy mapping, JWT org-claim to tenant binding,
  and the grant-parity matrix harness.
- Hardened fork defaults that upstream has not adopted (encryption
  fail-fast, default-deny policies, per-tenant rate limiting buckets).
- Fork infrastructure notes (GHCR publishing, `fork/` directory itself).

## What does not belong here

- Generic fixes and features with no tenant or Hub coupling — those are
  upstream PRs, not patches.
- Deployment manifests: cluster deployment lives in `cog-deploy`
  (`services/open-connector/`). This repo ships only the image and the
  upstream Helm chart under `deploy/helm/`; do not add manifests here.
- A separately hosted, externally reachable connector service: forbidden by
  `LICENSE.txt` condition 1a without OOMOL's written authorization, and out
  of scope for M6-09. Open-connector stays a private `ConnectionProvider`
  behind the Hub.
- Duplicated provider metadata, barrel files, provider-local clones of
  shared owners (`provider-runtime`, `provider-executors`,
  `provider-credentials`, `provider-proxy`, `cast`, `defineProviderProxy`,
  SigV4, guarded fetch), and any `src/` change that weakens `AGENTS.md`
  ownership or the clone-baseline ratchet.

## Current contents

The patch layer is currently documentary: the live diff sits on fork branches
and is itemized in `fork/PATCHES.md`, indexed by upstreamability in
`docs/upstream-pr-tracking.md`. No `*.patch` files are checked into
`patches/` yet. If generated patch files are added later, they follow the
naming `patches/<area>-<short-reason>.patch` (for example,
`patches/tenant-columns-single-tenant-upstream.patch`), one area per file,
each file headered with its `fork/PATCHES.md` row, its upstreamability
label, and the pinned upstream tag it applies against.

## Adding, upstreaming, or dropping a patch

1. Add a row to `fork/PATCHES.md` (area, change, status, upstream PR or the
   reason it stays fork-only) and index it in
   `docs/upstream-pr-tracking.md`.
2. Keep the diff narrow and revertable; keep tests beside the shared module
   they cover, not duplicated inside provider directories, per `AGENTS.md`.
3. To upstream: open the PR against `oomol-lab/open-connector` without tenant
   coupling, link it from `fork/PATCHES.md`, and on merge mark the row
   `upstreamed` and remove the fork diff at the next sync.
4. To drop: record `dropped` plus the reason (upstreamed, obsolete, rejected
   with rationale) — never silently delete a row.
5. Rollback is always available as pinned upstream tag plus patch-layer
   revert, with the Hub falling back to `ComposioProvider` and open-connector
   kept read-only.

## License and service guardrails

- `LICENSE.txt`, `LICENSE-APACHE-2.0.txt`, and `NOTICE.md` survive every
  patch and rebase. Patches must not strip copyright headers, license text,
  or third-party attributions, and must respect the v1.9.4 Apache-2.0
  boundary documented in `NOTICE.md`.
- No patch may create a hosted or managed service whose primary value is
  OpenConnector's functionality (connector gateway, integration platform,
  third-party account-connection API). That requires OOMOL's written
  authorization under `LICENSE.txt` condition 1a; M6-09 explicitly does not
  seek it.
