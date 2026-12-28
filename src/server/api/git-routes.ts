import type { CatalogStore } from "../../catalog-store.ts";
import type { ConnectionService } from "../../connection-service.ts";
import type { RuntimeExecutionOptions } from "../../core/runtime-execution.ts";
import type { RuntimeLogger } from "../../core/types.ts";
import type { IProviderLoader } from "../../providers/provider-loader.ts";
import type { PolicySnapshotProvider } from "./policy-snapshot.ts";

import { Hono } from "hono";
import { ExecutionPolicyError } from "../../core/execution-error.ts";
import { withRuntimeExecution } from "../../core/runtime-execution.ts";
import { resolveExecutionTarget } from "../../execution-target.ts";
import { ProviderDispatchRequestError, ProviderRequestError } from "../../providers/provider-runtime.ts";
import { forwardGit, parseGitRequest } from "../git/smart-http.ts";

interface GitOptions extends RuntimeExecutionOptions {
  logger?: RuntimeLogger;
  catalog: CatalogStore;
  connections: ConnectionService;
  providerLoader: IProviderLoader;
}

export function createGitRoutes(options: GitOptions, getPolicy: PolicySnapshotProvider): Hono {
  const app = new Hono();
  for (const endpoint of ["info/refs", "git-upload-pack", "git-receive-pack"]) {
    const method = endpoint === "info/refs" ? "GET" : "POST";
    app.on(method, `/git/:service/:connectionId/:repository{.+}/${endpoint}`, async (c) => {
      const { service, connectionId, repository: path } = c.req.param();
      const request = c.req.raw;
      const git = parseGitRequest(request, path, endpoint);
      const { repository, access, discovery } = git;

      const policy = await getPolicy(c);
      const decision = policy.evaluateGit(service, { connectionId, repository, access });
      if (!decision.allowed) throw new ExecutionPolicyError(decision);

      if (!options.catalog.providers.some((provider) => provider.service === service)) return c.body(null, 404);
      const provider = await options.providerLoader.loadGit?.(service);
      if (!provider) return c.body(null, 404);

      const operation = "git";
      const signal = request.signal;
      return withRuntimeExecution(options, { operation, service, connectionId }, async () => {
        const target = await resolveExecutionTarget({
          connections: options.connections,
          operation,
          service,
          connectionId,
          policy,
          signal,
        });
        try {
          const remote = await provider.resolve(repository, { getCredential: target.getCredential, signal });
          return await forwardGit(request, git, remote, (metrics) => {
            options.logger?.info(
              {
                service,
                connectionId,
                repository,
                access,
                discovery,
                upstreamStatus: metrics.upstreamStatus,
                upstreamContentType: metrics.upstreamContentType,
                uploadedBytes: metrics.uploadedBytes,
                downloadedBytes: metrics.downloadedBytes,
                elapsedMs: metrics.elapsedMs,
                aborted: metrics.aborted,
              },
              "Git transfer ended",
            );
          });
        } catch (error) {
          if (error instanceof ProviderDispatchRequestError) throw error;
          if (error instanceof ProviderRequestError) {
            options.logger?.warn(
              { service, connectionId, repository, status: error.status },
              "Git provider request failed",
            );
            return new Response(null, { status: error.status });
          }
          throw error;
        }
      });
    });
  }
  return app;
}
