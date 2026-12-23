import type { ConnectionService, ConnectionSummary, ManagedConnectionSummary } from "./connection-service.ts";
import type { SaasConnectionReference, StoredSaasConnection } from "./connection-store.ts";
import type { ActionPolicySnapshot } from "./core/action-policy.ts";
import type { ExecutionContext } from "./core/types.ts";
import type { MarketplaceService } from "./marketplace/marketplace-service.ts";
import type { SaasTriggerTransport } from "./triggers/common/proxy.ts";
import type { TriggerRequest } from "./triggers/request.ts";

import { isDeepStrictEqual } from "node:util";
import { ConnectionError } from "./connection-error.ts";
import { waitForSignal } from "./core/cancellation.ts";
import { connectionExecutionError, ExecutionError, ExecutionPolicyError } from "./core/execution-error.ts";
import { measureExecutionPhase } from "./core/execution-timing.ts";

export type ExecutionTarget =
  | { kind: "local"; summary?: ConnectionSummary; getCredential: ExecutionContext["getCredential"] }
  | { kind: "saas"; summary: ManagedConnectionSummary; reference: SaasConnectionReference }
  | { kind: "marketplace"; summary: ConnectionSummary };

interface ResolveExecutionTargetInput {
  connections: Pick<ConnectionService, "getConnectionSummary" | "resolveConnection">;
  service: string;
  connectionName?: string;
  connectionId?: string;
  operation: "action" | "proxy" | "trigger";
  triggerOperation?: TriggerRequest["operation"];
  transport?: SaasTriggerTransport;
  actionId?: string;
  marketplace?: MarketplaceService;
  policy?: ActionPolicySnapshot;
  signal?: AbortSignal;
}

/** Authorize before credential refresh and recheck the resolved identity before dispatch. */
export function resolveExecutionTarget(
  input: ResolveExecutionTargetInput & { operation: "proxy" | "trigger" },
): Promise<Exclude<ExecutionTarget, { kind: "marketplace" }>>;
export function resolveExecutionTarget(input: ResolveExecutionTargetInput): Promise<ExecutionTarget>;
export async function resolveExecutionTarget(input: ResolveExecutionTargetInput): Promise<ExecutionTarget> {
  return measureExecutionPhase("credentialMs", async () => {
    const authorize = (summary: ConnectionSummary | undefined): void => {
      if (input.operation !== "trigger" && summary?.authType === "no_auth") return;
      const decision = input.policy?.evaluateConnection(summary);
      if (decision && !decision.allowed) throw new ExecutionPolicyError(decision);
    };
    try {
      input.signal?.throwIfAborted();
      const within = input.policy?.within;
      const summary = await input.connections.getConnectionSummary(
        input.service,
        input.connectionName,
        input.connectionId,
        within,
      );
      input.signal?.throwIfAborted();
      authorize(summary);
      const connection = await waitForSignal(
        input.connections.resolveConnection(input.service, input.connectionName, input.connectionId, within),
        input.signal,
      );
      input.signal?.throwIfAborted();
      authorize(connection.summary);
      if (input.operation === "trigger" && connection.source === "marketplace") {
        throw new ExecutionError(
          "trigger_source_not_supported",
          "Marketplace connections do not support Triggers.",
          "unsupported",
        );
      }
      switch (connection.source) {
        case "local":
          return {
            kind: "local",
            summary: connection.summary,
            getCredential: async (service) => (service === input.service ? connection.credential : undefined),
          };
        case "saas":
          if (
            input.operation === "trigger" &&
            (connection.summary.authType !== "oauth2" ||
              !input.transport?.operations.some((allowed) => allowed === input.triggerOperation))
          )
            throw new ExecutionError(
              "trigger_source_not_supported",
              "This trigger operation requires a local connection. For hosted subscriptions, use POST /v1/saas/trigger-subscriptions. See https://connector.oomol.com/public/saas/docs",
              "unsupported",
            );
          return { kind: "saas", summary: connection.summary, reference: connection.reference };
        case "marketplace":
          if (input.operation === "proxy")
            throw new ExecutionError(
              "proxy_not_supported",
              "Marketplace connections do not support proxy execution.",
              "unsupported",
            );
          if (!input.actionId || !input.marketplace?.supportsAction(input.actionId)) {
            throw new ExecutionError(
              "connection_not_found",
              "The selected Marketplace connection does not support this action.",
              "not_found",
            );
          }
          return { kind: "marketplace", summary: connection.summary };
      }
    } catch (error) {
      if (error instanceof ConnectionError) {
        if (error.code === "connection_not_found") authorize(undefined);
        throw connectionExecutionError(error);
      }
      throw error;
    }
  });
}

interface ResolveTriggerTargetInput extends ResolveExecutionTargetInput {
  operation: "trigger";
  triggerOperation: TriggerRequest["operation"];
  connections: Pick<ConnectionService, "getConnectionSummary" | "resolveConnection" | "getStoredConnection">;
}

type TriggerTarget =
  | Extract<ExecutionTarget, { kind: "local" }>
  | (Extract<ExecutionTarget, { kind: "saas" }> & { stored: StoredSaasConnection });

export async function resolveTriggerTarget(input: ResolveTriggerTargetInput): Promise<TriggerTarget> {
  const target = await resolveExecutionTarget(input);
  if (target.kind === "local") return target;
  const stored = await input.connections.getStoredConnection(target.summary.id, input.policy?.within);
  if (
    stored.source !== "saas" ||
    stored.service !== input.service ||
    !isDeepStrictEqual(stored.reference, target.reference) ||
    stored.profile.accountId !== target.summary.profile.accountId
  )
    throw new ExecutionError(
      "trigger_connection_error",
      "The selected connection changed during Trigger execution.",
      "conflict",
    );
  return { ...target, stored };
}
