import type { IConnectServerOptions } from "../connect-server.ts";
import type { PolicySnapshotProvider } from "./policy-snapshot.ts";

import { Hono } from "hono";
import { ConnectionError } from "../../connection-error.ts";
import { ExecutionError } from "../../core/execution-error.ts";
import { withRuntimeExecution } from "../../core/runtime-execution.ts";
import { resolveExecutionTarget } from "../../execution-target.ts";
import { readRuntimeGrant } from "./auth.ts";
const permission = "github-git";
type GitOptions = Pick<IConnectServerOptions, "catalog" | "connections" | "providerHttpDispatch"> &
  Partial<Pick<IConnectServerOptions, "network">>;
export function createGitSmartHttpRoutes(options: GitOptions, getPolicy: PolicySnapshotProvider): Hono {
  const app = new Hono();
  for (const op of ["info/refs", "git-upload-pack", "git-receive-pack"]) {
    app.on(op === "info/refs" ? "GET" : "POST", `/git/github/:connection/:owner/:repo/${op}`, async (c) => {
      const grant = readRuntimeGrant(c);
      if (!grant?.allowedProxies.includes(permission)) return c.body(null, 403);
      const policy = await getPolicy(c);
      if (!policy.evaluateProxy(permission).allowed || !policy.evaluateProxy("github").allowed)
        return c.body(null, 403);
      if (!options.catalog.providers.some((p) => p.service === "github")) return c.body(null, 404);
      const { connection: connectionId, owner, repo } = c.req.param();
      if (!connectionId || !owner || !repo) return c.body(null, 404);
      if (!grant.allowedConnections?.includes(connectionId)) return c.body(null, 403);
      const { matchGitRequest, forwardGit, gitTransferLimit } =
        await import("../../providers/github/git-smart-http.ts");
      const request = c.req.raw;
      const target = matchGitRequest(request, owner, repo, op);
      if (!target) return c.body(null, 400);
      if (Number(request.headers.get("content-length")) > gitTransferLimit) return c.body(null, 413);
      const signal = request.signal;
      if (signal.aborted) return c.body(null, 400);
      try {
        return await withRuntimeExecution(
          options,
          { operation: "proxy", service: "github", connectionId },
          async () => {
            if (!(await options.connections.getConnectionSummary("github", undefined, connectionId, policy.within)))
              return c.body(null, 404);
            const selected = await resolveExecutionTarget({
              connections: options.connections,
              service: "github",
              connectionId,
              policy,
              operation: "proxy",
              signal,
            });
            if (selected.kind !== "local") return c.body(null, 501);
            return forwardGit(
              request,
              target,
              { getCredential: selected.getCredential, signal },
              `/v1/git/github/${connectionId}`,
            );
          },
        );
      } catch (error) {
        if (signal.aborted) return c.body(null, 400);
        if (
          (error instanceof ConnectionError && error.code === "connection_not_found") ||
          (error instanceof ExecutionError && error.kind === "not_found")
        )
          return c.body(null, 404);
        if (error instanceof ExecutionError && error.kind === "forbidden") return c.body(null, 403);
        return c.body(null, 502);
      }
    });
  }
  return app;
}
