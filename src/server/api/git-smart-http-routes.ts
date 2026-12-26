import type { IConnectServerOptions } from "../connect-server.ts";
import type { PolicySnapshotProvider } from "./policy-snapshot.ts";

import { Hono } from "hono";
import { ConnectionError } from "../../connection-error.ts";
import { ExecutionError } from "../../core/execution-error.ts";
import { withRuntimeExecution } from "../../core/runtime-execution.ts";
import { resolveExecutionTarget } from "../../execution-target.ts";
import { ProviderDispatchRequestError, ProviderRequestError } from "../../providers/provider-runtime.ts";
import { readRuntimeGrant } from "./auth.ts";
interface GitOptions extends Pick<
  IConnectServerOptions,
  "catalog" | "connections" | "providerLoader" | "providerHttpDispatch" | "network" | "publicOrigin"
> {}
export function createGitSmartHttpRoutes(options: GitOptions, getPolicy: PolicySnapshotProvider): Hono {
  const app = new Hono();
  const mount = new URL(options.publicOrigin).pathname.replace(/\/+$/, "");
  for (const op of ["info/refs", "git-upload-pack", "git-receive-pack"]) {
    app.on(op === "info/refs" ? "GET" : "POST", `/git/:service/:connection/:owner/:repo/${op}`, async (c) => {
      const { service, connection: connectionId } = c.req.param();
      if (!service || !connectionId) return c.body(null, 404);
      const permission = `${service}-git`;
      const grant = readRuntimeGrant(c);
      if (!grant?.allowedProxies.includes(permission)) return c.body(null, 403);
      const policy = await getPolicy(c);
      if (!policy.evaluateProxy(permission).allowed || !policy.evaluateProxy(service).allowed) return c.body(null, 403);
      if (!options.catalog.providers.some((p) => p.service === service)) return c.body(null, 404);
      if (!grant.allowedConnections?.includes(connectionId)) return c.body(null, 403);
      const proxy = await options.providerLoader.loadProxyExecutor(service);
      if (!proxy?.prepareStream) return c.body(null, 404);
      const { method, url, body, signal } = c.req.raw;
      const headers = new Headers();
      for (const name of ["git-protocol", "content-type", "content-encoding", "content-length"]) {
        const value = c.req.header(name);
        if (value !== undefined) headers.set(name, value);
      }
      const prefix = `/v1/git/${service}/${encodeURIComponent(connectionId)}`;
      const parsed = new URL(url);
      if (!parsed.pathname.startsWith(prefix + "/")) return c.body(null, 400);
      const transfer = proxy.prepareStream({
        method,
        body,
        signal,
        headers,
        path: parsed.pathname.slice(prefix.length) + parsed.search,
        gatewayPath: mount + prefix,
      });
      if (typeof transfer === "number") return c.body(null, transfer);
      if (transfer.access !== "read") {
        const push = `${permission}-push`;
        if (transfer.access !== "write" || !grant.allowedProxies.includes(push) || !policy.evaluateProxy(push).allowed)
          return c.body(null, 403);
      }
      if (signal.aborted) return c.body(null, 400);
      try {
        return await withRuntimeExecution(options, { operation: "proxy", service, connectionId }, async () => {
          if (!(await options.connections.getConnectionSummary(service, undefined, connectionId, policy.within)))
            return c.body(null, 404);
          const selected = await resolveExecutionTarget({
            connections: options.connections,
            service,
            connectionId,
            policy,
            operation: "proxy",
            signal,
          });
          if (selected.kind !== "local") return c.body(null, 501);
          return transfer.send({ getCredential: selected.getCredential, signal });
        });
      } catch (error) {
        if (error instanceof ProviderDispatchRequestError) throw error;
        if (signal.aborted) return c.body(null, 400);
        if (
          error instanceof ProviderRequestError &&
          Number.isInteger(error.status) &&
          error.status >= 400 &&
          error.status < 500
        )
          return new Response(null, { status: error.status });
        if (
          (error instanceof ConnectionError && error.code === "connection_not_found") ||
          (error instanceof ExecutionError && error.kind === "not_found")
        )
          return c.body(null, 404);
        if (
          error instanceof ExecutionError &&
          (error.code === "oauth_reauth_required" || error.code === "oauth_token_expired")
        )
          return c.body(null, 401);
        if (error instanceof ExecutionError && error.kind === "forbidden") return c.body(null, 403);
        if (error instanceof ExecutionError && error.code === "proxy_not_supported") return c.body(null, 501);
        return c.body(null, 502);
      }
    });
  }
  return app;
}
