import type { ConnectionAccessAction } from "./connection-acl.ts";
import type { ConnectionShareGrant } from "./connection-sharing.ts";

/**
 * Hub versus open-connector grant parity contract.
 *
 * The JSON matrix in `hub-grant-matrix.json` records the Hub verdict for
 * every case. This test evaluates the same case through the open-connector
 * production seams and requires agreement on allow/deny, HTTP status, and
 * error code. The evaluator composes existing owners (OC-1..OC-5) instead
 * of reimplementing them:
 *
 * - TTL expiry via `isTokenExpired` (fail-closed on malformed values).
 * - Connection allowlist via `ActionPolicySnapshot.evaluateConnection`
 *   under hardened default-deny (`requireExplicitPolicy`).
 * - Tenant isolation and share grants via `canAccessConnection`.
 *
 * Only the parity-specific mapping is local: token presence, run binding,
 * rate-limit precedence, and the 401/403/429 status mapping.
 */
import { describe, expect, it } from "vitest";
import { ActionPolicySnapshot } from "../../core/action-policy.ts";
import { isTokenExpired } from "../storage/runtime-token-service.ts";
import { canAccessConnection } from "./connection-acl.ts";
import matrix from "./hub-grant-matrix.json" with { type: "json" };

/** Relative TTL spec used by the matrix; resolved to a real instant at test time. */
type ExpiresAtSpec = "future" | "expired" | "malformed" | "missing";

interface ParityGrant {
  tenantId: string;
  allowedConnections?: string[];
  expiresAt: ExpiresAtSpec;
  runId?: string;
}

interface ParityRequest {
  tenantId: string;
  subject: string;
  connectionId: string;
  connectionTenantId: string;
  action: ConnectionAccessAction;
  runId?: string;
  token: "valid" | "missing" | "unknown" | "revoked";
  rateLimited: boolean;
  shares: ConnectionShareGrant[];
}

interface ParityExpected {
  allow: boolean;
  httpStatus: number;
  errorCode: string | null;
}

interface ParityCase {
  id: string;
  category: string;
  description: string;
  grant: ParityGrant;
  request: ParityRequest;
  expected: ParityExpected;
}

interface ParityVerdict {
  allow: boolean;
  httpStatus: number;
  errorCode: string | null;
}

/** Resolve a relative TTL spec to the concrete `expiresAt` the token service sees. */
function resolveExpiresAt(spec: ExpiresAtSpec, now: number): string | undefined {
  if (spec === "missing") return undefined;
  if (spec === "malformed") return "not-a-date";
  if (spec === "expired") return new Date(now - 60_000).toISOString();
  return new Date(now + 600_000).toISOString();
}

/**
 * Evaluate one parity case through the open-connector seams.
 * Precedence is part of the contract: authentication (401) wins over
 * throttling (429), which wins over authorization (403).
 */
function evaluateParity(grant: ParityGrant, request: ParityRequest, now: number): ParityVerdict {
  if (request.token !== "valid") {
    return { allow: false, httpStatus: 401, errorCode: "unauthorized" };
  }
  if (isTokenExpired({ expiresAt: resolveExpiresAt(grant.expiresAt, now) }, now)) {
    return { allow: false, httpStatus: 401, errorCode: "token_expired" };
  }
  if (request.rateLimited) {
    return { allow: false, httpStatus: 429, errorCode: "rate_limited" };
  }
  if (grant.runId !== undefined && request.runId !== grant.runId) {
    return { allow: false, httpStatus: 403, errorCode: "run_mismatch" };
  }
  const aclAllowed = canAccessConnection(
    { tenantId: request.tenantId, subject: request.subject, allowedConnections: grant.allowedConnections },
    { id: request.connectionId, tenantId: request.connectionTenantId },
    request.shares,
    request.action,
  );
  if (!aclAllowed) {
    const code = request.tenantId === request.connectionTenantId ? "connection_not_allowed" : "tenant_forbidden";
    return { allow: false, httpStatus: 403, errorCode: code };
  }
  const snapshot = new ActionPolicySnapshot(
    { allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: [] },
    { allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: [] },
    {
      allowedActions: [],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: grant.allowedConnections,
    },
    undefined,
    true,
  );
  const policy = snapshot.evaluateConnection(request.connectionId);
  if (!policy.allowed) {
    return { allow: false, httpStatus: 403, errorCode: "connection_not_allowed" };
  }
  return { allow: true, httpStatus: 200, errorCode: null };
}

const cases = (matrix as { cases: ParityCase[] }).cases;

describe("hub versus open-connector grant parity", () => {
  it("covers at least 20 allow/deny cases across every required dimension", () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
    const categories = new Set(cases.map((entry) => entry.category));
    for (const required of ["ttl", "run_binding", "allowlist", "tenant_isolation", "auth", "rate_limit"]) {
      expect(categories.has(required)).toBe(true);
    }
    const statuses = new Set(cases.map((entry) => entry.expected.httpStatus));
    for (const required of [200, 401, 403, 429]) {
      expect(statuses.has(required)).toBe(true);
    }
    expect(cases.some((entry) => entry.expected.allow)).toBe(true);
    expect(cases.some((entry) => !entry.expected.allow)).toBe(true);
  });

  it("agrees with the Hub verdict on every matrix case", () => {
    const now = Date.now();
    for (const entry of cases) {
      const verdict = evaluateParity(entry.grant, entry.request, now);
      expect(verdict, `${entry.id} (${entry.description}): Hub expects ${JSON.stringify(entry.expected)}`).toEqual(
        entry.expected,
      );
    }
  });

  it("denies an empty allowlist while a wildcard allowlist passes the same connection", () => {
    const now = Date.now();
    const denied = cases.find((entry) => entry.id === "ALLOW-03")!;
    const wildcard = cases.find((entry) => entry.id === "ALLOW-02")!;
    expect(evaluateParity(denied.grant, denied.request, now).allow).toBe(false);
    expect(evaluateParity(wildcard.grant, wildcard.request, now).allow).toBe(true);
  });

  it("keeps cross-tenant visibility denied without a share grant", () => {
    const now = Date.now();
    const isolated = cases.find((entry) => entry.id === "TEN-02")!;
    const shared = cases.find((entry) => entry.id === "TEN-03")!;
    expect(evaluateParity(isolated.grant, isolated.request, now)).toEqual(isolated.expected);
    expect(evaluateParity(shared.grant, shared.request, now).allow).toBe(true);
  });
});
