# Default provider switch evaluation

> Status: **evaluation only — no switch in M6.** This document records the
> criteria, blast radius, and rollback plan for a hypothetical future switch
> of the Hub default `ConnectionProvider` from `ComposioProvider` to
> open-connector. It makes **no code changes** and adds **no deployment
> manifests**. Cluster deployment stays in `cog-deploy`
> (`services/open-connector/`); this repo ships only the image and the
> upstream Helm chart under `deploy/helm/`.

Companions: `docs/upstream-pr-tracking.md` (divergence counts,
upstreamability index, sync discipline), `patches/README.md` (patch-layer
rules), `fork/PATCHES.md` (authoritative row-by-row diff ledger),
`fork/FORK.md` (remotes, CI, deployment placement).

## 1. Scope and non-goals

- In scope: what would have to be true before the Hub could safely flip its
  default provider, what would break if the flip went wrong, and how to roll
  back.
- Out of scope for M6-09: the flip itself, any Hub C15/C16/tenant/policy
  facade work, any `ComposioProvider` implementation work, any separately
  hosted or externally reachable connector service, and any deployment
  manifest in this repo.
- Governance invariants assumed throughout (see `docs/upstream-pr-tracking.md`
  and `patches/README.md`): Hub remains the sole facade; open-connector is
  only a private `ConnectionProvider` behind the Hub and agents/CLIs never
  connect directly or hold an admin token; `LICENSE.txt` / `NOTICE.md` are
  retained with the v1.9.4 Apache-2.0 boundary; `LICENSE.txt` condition 1a
  (no standalone hosted connector service without OOMOL's written
  authorization) holds.

## 2. Current state (M6 baseline)

- The Hub default provider is `ComposioProvider`. Open-connector is an
  eligible private provider behind the Hub, not the default.
- The fork carries a structural tenancy divergence from upstream
  (single-tenant upstream vs `tenant_id`/`subject` columns, tenant-scoped
  stores, and a Hub grant contract here). Behind/ahead counts are tracked in
  `docs/upstream-pr-tracking.md`; blind merges and blind rebases are
  forbidden and syncs are quarterly and reviewed.
- M6-09 close-out that a future switch would depend on:
  - Single-tenant connection ownership with cross-tenant visibility only
    through explicit `ConnectionShareGrant` records (tenant-wide or
    subject-scoped, read vs use), enforced by connection-acl
    `canAccess`/`filterListable` with token `allowedConnections` as an
    additional deny gate.
  - Instance-level, tenant-agnostic default-encryption rotation via the
    existing `rotateSecretCodec` seam (never branches on tenant).
  - Hub-consumable snake_case audit export: every record carries `run_id`,
    `trace_id`, `action`, and `status` (`success`|`error`), exports only
    explicitly picked safe fields (no access/refresh tokens), and paginates
    incrementally via opaque store-cursor passthrough with a streaming
    generator that fails fast on stalled cursors.
  - Hub/open-connector grant parity as a JSON-matrix contract
    (`hub-grant-matrix.json` + parity test over `isTokenExpired`,
    `ActionPolicySnapshot.evaluateConnection`, and `canAccessConnection`,
    precedence auth 401 > throttle 429 > authz 403).
  - Minimal upstream-first patch layer with rollback via pinned upstream tag
    plus patch revert.

## 3. Switch criteria (all must hold; evaluation only after M6)

A switch proposal after M6 must demonstrate each gate below with evidence
(commands, test runs, dashboards). Failing any gate blocks the switch.

### 3.1 Functional and contract parity

- Grant-parity matrix stays green on the switch candidate build, including
  the ≥20 contract cases (allow/deny agreement on allow, `httpStatus`, and
  `errorCode`).
- Tenant isolation holds end to end: a token issued for tenant A cannot
  `list`/`read` tenant B connections, verified via API and via direct store
  query; `ConnectionShareGrant` semantics (tenant-wide vs subject-scoped,
  read vs use) behave as documented and `allowedConnections` remains a deny
  gate on top of ACL.
- Runtime grants are short-lived and run-bound: issuance without TTL or
  without `run_id` is rejected, default TTL is ≤15 min and never exceeds the
  Run, expired/revoked tokens return `401`, `disconnect` immediately
  invalidates previously issued tokens, and a token is unusable after its Run
  ends.
- Policy is default-deny: empty `allowedActions`/`allowedConnections` allows
  nothing (`403` on all actions); only listed action/connection pairs
  succeed; violations are audited.

### 3.2 Audit, security, and limits

- Audit export is complete, token-free, and reconcilable: every exported
  record contains `run_id`/`trace_id`/`action`/`status`, no record carries
  token material, and the Hub can incrementally consume and reconcile the
  stream (cursor pagination + stalled-cursor failure behavior verified).
- Encryption by default with working rotation: with default encryption on,
  at-rest scans find no plaintext secret; after rotation, old ciphertext
  remains decryptable and new writes use the new key (synthetic-key drill
  evidence with post-test cleanup, `pendingSynthetics` 0).
- Per-tenant rate limits on `/v1` and `/mcp`: over-limit returns `429` +
  `Retry-After` with independent per-tenant counters; thresholds and
  monitoring are numbered before the switch.

### 3.3 Provider coverage and operations

- Every `ComposioProvider` action/connection the Hub default path depends on
  has an open-connector equivalent (catalog + executor + credential flow) or
  an explicit, signed-off gap list with workarounds. No silent capability
  loss.
- Upstream health: divergence snapshot refreshed, every active
  `fork/PATCHES.md` row confirmed to still apply, CI (`ci.yml`: lint,
  typecheck, format, tests) green on the candidate pin, and upstreamable rows
  have linked upstream PRs (or recorded rejections) so the candidate is not
  carrying upstreamable debt into a default role.
- Runbooks exist for the switch window: owner, freeze window, health checks,
  log/metrics queries, and on-call escalation. Deployment itself is a
  `cog-deploy` change, reviewed there — this evaluation adds no manifests.

### 3.4 Governance

- `LICENSE.txt` / `LICENSE-APACHE-2.0.txt` / `NOTICE.md` retention verified
  on the candidate pin, including the v1.9.4 boundary.
- No standalone hosted-service exposure introduced by the switch path
  (`LICENSE.txt` condition 1a); open-connector stays a private provider
  behind the Hub facade.

## 4. Blast radius (if the switch went wrong)

| Area | Exposure |
| --- | --- |
| Hub default routing | Every new connection/action that relies on the default provider follows the new path; a bad default affects all tenants, not one. |
| Grants and tokens | TTL/run-binding misbehavior widens or narrows access: over-permissive grants leak cross-tenant data; over-strict grants break agents with `401`/`403` storms. Precedence is auth (401) > throttle (429) > authz (403); misordering confuses Hub retry logic. |
| Connection visibility | ACL/share misconfiguration either leaks connections across tenants or hides legitimately shared ones; `allowedConnections` deny-gate regressions fail open. |
| Audit and reconciliation | Missing `run_id`/`trace_id`/`action`/`status` fields or token leakage into exports breaks Hub reconciliation and creates a credential-spill incident. |
| Catalog and providers | Gaps in action coverage or credential flows surface as per-app outages (OAuth, scopes, pagination, error mapping) concentrated on the apps the default path serves. |
| Rate limiting | Wrong buckets (global instead of per-tenant, or vice versa) cause either noisy-neighbor outages or ineffective abuse protection with `429` spikes. |
| Operations | Because deployment lives in `cog-deploy`, a bad switch requires a cross-repo coordinated rollback (Hub config + provider revision); in-repo-only fixes cannot complete it. |

The blast radius is Hub-wide by definition — that is why the default stays
with `ComposioProvider` through M6 and why the rollback below is a Hub config
revert, not a data migration.

## 5. Rollback plan (pinned tag + patch revert, Hub falls back)

Rollback never rewrites history and never migrates data. It is:

1. **Pin the last-known-good upstream tag** plus a **patch-layer revert** to
   the pre-switch fork revision (per `patches/README.md`: one area per file,
   each headered with its `fork/PATCHES.md` row, upstreamability label, and
   pinned tag). Because the patch layer is minimal and revertable, rollback
   is a revert, not a rewrite.
2. **Flip the Hub default back to `ComposioProvider`** in `cog-deploy`
   configuration (Hub-side change; no manifest change in this repo).
3. **Keep open-connector read-only** behind the Hub while verifying: serve
   reads and audit exports, refuse new writes/connections until the Hub
   confirms the fallback is healthy.
4. **Verify the fallback** with the same gates as §3 in miniature:
   grant-parity matrix green, isolation spot checks pass, audit export
   reconciles, CI green on the rollback pin, divergence snapshot refreshed.
5. **Record the outcome** in `fork/PATCHES.md` (row status + reason) and in
   `docs/upstream-pr-tracking.md` (counts + date), so the next switch attempt
   starts from a current ledger.

Expected rollback properties: no credential re-entry (stored credentials are
not moved by the switch), no audit rewrite (exports are append-only), and no
license/service-surface change (retention and condition 1a hold throughout).

## 6. Decision for M6: no switch

- **Decision: do not switch the default provider in M6 (including M6-09).**
  This document is the evaluation artifact; the switch is explicitly out of
  scope per `docs/upstream-pr-tracking.md` ("evaluation only after M6") and
  `patches/README.md` (M6-09 does not seek hosted-service authorization and
  adds no manifests).
- A post-M6 switch proposal must re-run every §3 gate against a fresh
  divergence snapshot and land as its own reviewed change with a `cog-deploy`
  rollout plan and the §5 rollback pre-staged. Until then, `ComposioProvider`
  remains the default and open-connector remains the private provider under
  evaluation.

## 7. References

- `docs/upstream-pr-tracking.md` — divergence snapshot, upstreamability
  index, no-blind-merge/rebase rule, LICENSE/NOTICE and no-hosted-service
  sections.
- `patches/README.md` — patch-layer principles, rollback definition.
- `fork/PATCHES.md` — authoritative per-area ledger.
- `fork/FORK.md` — remotes, CI, deployment placement (`cog-deploy` owns
  cluster manifests).
