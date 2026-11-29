/**
 * Explicit cross-tenant share grants for connections.
 * The connection row stays owned by exactly one tenant; a grant only
 * records that the owner tenant lets a grantee tenant (optionally one
 * subject) see or use that connection id.
 */

/** Share permission: `read` allows list/read, `use` additionally allows execution. */
export type SharePermission = "read" | "use";

/** One explicit grant from the owning tenant to a grantee tenant. */
export interface ConnectionShareGrant {
  connectionId: string;
  ownerTenantId: string;
  granteeTenantId: string;
  /** When set, only this subject inside the grantee tenant may use the grant. */
  granteeSubject?: string;
  permission: SharePermission;
}

/** Named options for grantShare. */
export interface GrantShareInput {
  granteeTenantId: string;
  granteeSubject?: string;
  permission?: SharePermission;
}

/** Stable error for invalid share operations. */
export class ConnectionShareError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function keyFor(connectionId: string, granteeTenantId: string, granteeSubject?: string): string {
  return [connectionId, granteeTenantId, granteeSubject ?? ""].join("|");
}

/**
 * In-memory registry of explicit share grants. Production persistence can
 * back this with the runtime database; the ACL seam only reads grants.
 */
export class ConnectionSharingService {
  private readonly grants = new Map<string, ConnectionShareGrant>();

  /**
   * Record that `ownerTenantId` shares `connectionId` with a grantee tenant.
   */
  grantShare(ownerTenantId: string, connectionId: string, input: GrantShareInput): ConnectionShareGrant {
    if (!ownerTenantId) throw new ConnectionShareError("invalid_tenant", "ownerTenantId is required.");
    if (!connectionId) throw new ConnectionShareError("invalid_connection", "connectionId is required.");
    if (!input.granteeTenantId) throw new ConnectionShareError("invalid_tenant", "granteeTenantId is required.");
    if (input.granteeTenantId === ownerTenantId && !input.granteeSubject) {
      throw new ConnectionShareError("self_share", "Cannot share a connection with its owning tenant.");
    }
    const grant: ConnectionShareGrant = {
      connectionId,
      ownerTenantId,
      granteeTenantId: input.granteeTenantId,
      granteeSubject: input.granteeSubject,
      permission: input.permission ?? "read",
    };
    this.grants.set(keyFor(connectionId, grant.granteeTenantId, grant.granteeSubject), grant);
    return grant;
  }

  /**
   * Remove a previously granted share. Returns true when a grant existed.
   */
  revokeShare(connectionId: string, granteeTenantId: string, granteeSubject?: string): boolean {
    return this.grants.delete(keyFor(connectionId, granteeTenantId, granteeSubject));
  }

  /** List every grant recorded for one connection. */
  listShares(connectionId: string): ConnectionShareGrant[] {
    const grants: ConnectionShareGrant[] = [];
    for (const grant of this.grants.values()) {
      if (grant.connectionId === connectionId) grants.push(grant);
    }
    return grants;
  }
}
