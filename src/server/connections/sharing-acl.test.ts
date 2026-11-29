import { describe, expect, it } from "vitest";
import { canReadConnection, canUseConnection, filterListableConnections } from "./connection-acl.ts";
import { ConnectionSharingService } from "./connection-sharing.ts";

const ALPHA = "alpha";
const BETA = "beta";

describe("connection tenant isolation", () => {
  it("prevents tenant B from listing or reading tenant A connection without a grant", () => {
    const sharing = new ConnectionSharingService();
    const connection = {
      id: "conn-1",
      tenantId: ALPHA,
      ownerSubject: "service:admin",
      service: "github",
      connectionName: "main",
    };
    const caller = { tenantId: BETA, subject: "service:admin" };
    expect(filterListableConnections(caller, [connection], sharing.listShares(connection.id))).toEqual([]);
    expect(canReadConnection(caller, connection, sharing.listShares(connection.id))).toBe(false);
  });

  it("grants tenant B read access after an explicit share, but use requires the use permission", () => {
    const sharing = new ConnectionSharingService();
    const connection = {
      id: "conn-1",
      tenantId: ALPHA,
      ownerSubject: "service:admin",
      service: "github",
      connectionName: "main",
    };
    const caller = { tenantId: BETA, subject: "service:admin" };
    sharing.grantShare(ALPHA, connection.id, { granteeTenantId: BETA, permission: "read" });
    expect(canReadConnection(caller, connection, sharing.listShares(connection.id))).toBe(true);
    expect(filterListableConnections(caller, [connection], sharing.listShares(connection.id))).toHaveLength(1);
    expect(canUseConnection(caller, connection, sharing.listShares(connection.id))).toBe(false);
  });

  it("allows use after a use grant and denies again after revoke", () => {
    const sharing = new ConnectionSharingService();
    const connection = {
      id: "conn-2",
      tenantId: ALPHA,
      ownerSubject: "service:admin",
      service: "github",
      connectionName: "main",
    };
    const caller = { tenantId: BETA, subject: "service:admin" };
    sharing.grantShare(ALPHA, connection.id, { granteeTenantId: BETA, permission: "use" });
    expect(canUseConnection(caller, connection, sharing.listShares(connection.id))).toBe(true);
    expect(sharing.revokeShare(connection.id, BETA)).toBe(true);
    expect(canReadConnection(caller, connection, sharing.listShares(connection.id))).toBe(false);
    expect(filterListableConnections(caller, [connection], sharing.listShares(connection.id))).toEqual([]);
  });

  it("restricts a user-scoped grant to the named subject", () => {
    const sharing = new ConnectionSharingService();
    const connection = {
      id: "conn-3",
      tenantId: ALPHA,
      ownerSubject: "user:owner",
      service: "slack",
      connectionName: "ops",
    };
    sharing.grantShare(ALPHA, connection.id, {
      granteeTenantId: BETA,
      granteeSubject: "user:bob",
      permission: "use",
    });
    const bob = { tenantId: BETA, subject: "user:bob" };
    const alice = { tenantId: BETA, subject: "user:alice" };
    expect(canUseConnection(bob, connection, sharing.listShares(connection.id))).toBe(true);
    expect(canReadConnection(alice, connection, sharing.listShares(connection.id))).toBe(false);
    expect(filterListableConnections(alice, [connection], sharing.listShares(connection.id))).toEqual([]);
  });

  it("keeps same-tenant owners visible while a scoped token and a foreign wildcard token stay blind", () => {
    const owned = {
      id: "conn-a",
      tenantId: ALPHA,
      ownerSubject: "service:admin",
      service: "github",
      connectionName: "a",
    };
    const other = {
      id: "conn-b",
      tenantId: ALPHA,
      ownerSubject: "service:admin",
      service: "github",
      connectionName: "b",
    };
    const ownerCaller = { tenantId: ALPHA, subject: "service:admin" };
    expect(filterListableConnections(ownerCaller, [owned, other], () => []).map((c) => c.id)).toEqual([
      "conn-a",
      "conn-b",
    ]);
    const scopedCaller = { tenantId: ALPHA, subject: "service:admin", allowedConnections: ["conn-b"] };
    expect(filterListableConnections(scopedCaller, [owned, other], () => []).map((c) => c.id)).toEqual(["conn-b"]);
    expect(canReadConnection(scopedCaller, owned, [])).toBe(false);
    const foreignWildcard = { tenantId: BETA, subject: "service:admin", allowedConnections: ["*"] };
    expect(filterListableConnections(foreignWildcard, [owned, other], () => [])).toEqual([]);
    expect(canReadConnection(foreignWildcard, owned, [])).toBe(false);
  });

  it("rejects self shares and grants for another tenant", () => {
    const sharing = new ConnectionSharingService();
    expect(() => sharing.grantShare(ALPHA, "conn-x", { granteeTenantId: ALPHA })).toThrowError(/owning tenant/);
    sharing.grantShare(ALPHA, "conn-x", { granteeTenantId: BETA, permission: "read" });
    const caller = { tenantId: "gamma", subject: "service:admin" };
    const connection = {
      id: "conn-x",
      tenantId: ALPHA,
      ownerSubject: "service:admin",
      service: "github",
      connectionName: "x",
    };
    expect(canReadConnection(caller, connection, sharing.listShares(connection.id))).toBe(false);
  });
});
