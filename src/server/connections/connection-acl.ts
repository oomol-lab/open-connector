/**
 * ACL enforcement for connections: tenant/org/user isolation plus
 * explicit share grants. Same tenant always wins; cross-tenant access
 * requires a matching grant from the owning tenant.
 */
import type { ConnectionShareGrant } from "./connection-sharing.ts";

/** Connection identity the ACL needs: owner tenant plus stable id. */
export interface AclConnection {
  id: string;
  tenantId: string;
}

/** Caller identity: tenant isolation, subject (user) isolation, token scope. */
export interface AclCaller {
  tenantId: string;
  subject: string;
  /** Token-level allow-list; `["*"]` means every connection the tenant can see. Absent means unconstrained. */
  allowedConnections?: string[];
}

/** Action under test: list/read need read, use needs use. */
export type ConnectionAccessAction = "list" | "read" | "use";

function tokenAllows(caller: AclCaller, connectionId: string): boolean {
  if (caller.allowedConnections === undefined) return true;
  return caller.allowedConnections.includes("*") || caller.allowedConnections.includes(connectionId);
}

function grantMatches(grant: ConnectionShareGrant, caller: AclCaller, action: ConnectionAccessAction): boolean {
  if (grant.granteeTenantId !== caller.tenantId) return false;
  if (grant.granteeSubject !== undefined && grant.granteeSubject !== caller.subject) return false;
  if (action === "use") return grant.permission === "use";
  return grant.permission === "read" || grant.permission === "use";
}

/**
 * Whether `caller` may perform `action` on `connection` given its grants.
 */
export function canAccessConnection(
  caller: AclCaller,
  connection: AclConnection,
  shares: readonly ConnectionShareGrant[],
  action: ConnectionAccessAction,
): boolean {
  if (caller.tenantId === connection.tenantId) return tokenAllows(caller, connection.id);
  if (!tokenAllows(caller, connection.id)) return false;
  return shares.some((grant) => grantMatches(grant, caller, action));
}

/** Whether `caller` may read connection metadata. */
export function canReadConnection(
  caller: AclCaller,
  connection: AclConnection,
  shares: readonly ConnectionShareGrant[],
): boolean {
  return canAccessConnection(caller, connection, shares, "read");
}

/** Whether `caller` may execute with the connection credential. */
export function canUseConnection(
  caller: AclCaller,
  connection: AclConnection,
  shares: readonly ConnectionShareGrant[],
): boolean {
  return canAccessConnection(caller, connection, shares, "use");
}

/**
 * Filter a connection list down to what `caller` may see.
 * Accepts either a per-connection resolver or one shared grant set.
 */
export function filterListableConnections<T extends AclConnection>(
  caller: AclCaller,
  connections: readonly T[],
  sharesOrResolve: readonly ConnectionShareGrant[] | ((connectionId: string) => readonly ConnectionShareGrant[]),
): T[] {
  return connections.filter((connection) => {
    const shares = typeof sharesOrResolve === "function" ? sharesOrResolve(connection.id) : sharesOrResolve;
    return canAccessConnection(caller, connection, shares, "list");
  });
}
