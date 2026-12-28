import type { ScopeFilter } from "./scope.ts";
import type { ActionDefinition } from "./types.ts";

export type PolicySource = "deployment" | "runtime" | "token";

export type PolicyErrorCode =
  | "action_not_allowed"
  | "action_blocked"
  | "proxy_not_allowed"
  | "proxy_blocked"
  | "connection_not_allowed"
  | "trigger_not_allowed"
  | "trigger_blocked"
  | "git_not_allowed"
  | "git_blocked";

export interface PolicyCheck {
  source: PolicySource;
  outcome: "allow_match" | "block_match" | "allow_miss";
  rule?: string;
}

export type ActionPolicyDecision =
  | { allowed: true; checks: PolicyCheck[] }
  | {
      allowed: false;
      code: PolicyErrorCode;
      message: string;
      checks: PolicyCheck[];
    };

export interface PolicyRules {
  allowedActions: string[];
  blockedActions: string[];
  allowedProxies: string[];
  blockedProxies: string[];
  allowedTriggers?: string[];
  blockedTriggers?: string[];
  allowedGit?: string[];
  blockedGit?: string[];
}

/** The connection facts a grant is checked against. */
export interface ConnectionGrantTarget {
  id?: string;
  /** Isolation scope stored with the connection; absent for an unscoped connection. */
  scope?: string;
}

export interface GitGrant {
  connectionId: string;
  repository: string;
  access: "read" | "write";
}

export interface TokenPolicy {
  allowedActions: string[];
  blockedActions: string[];
  allowedProxies: string[];
  allowedConnections?: string[];
  allowedTriggers?: string[];
  allowedGit?: GitGrant[];
  /** Set from the stored runtime token, never from a request. Ignored when a token policy is updated. */
  scope?: string;
}

export interface RuntimePolicyState {
  deployment: PolicyRules;
  runtime: PolicyRules;
  updatedAt?: string;
}

export interface ActionPolicyConfig {
  allowedActions?: string[];
  blockedActions?: string[];
  allowedProxies?: string[];
  blockedProxies?: string[];
  allowedTriggers?: string[];
  allowedGit?: string[];
  blockedTriggers?: string[];
  blockedGit?: string[];
}

interface CompiledRule {
  pattern: string;
  matches(value: string): boolean;
}

interface CompiledLayer {
  source: PolicySource;
  allowedActions: CompiledRule[];
  blockedActions: CompiledRule[];
  allowedProxies: CompiledRule[];
  blockedProxies: CompiledRule[];
  allowedTriggers: CompiledRule[];
  allowedGit: CompiledRule[];
  blockedTriggers: CompiledRule[];
  blockedGit: CompiledRule[];
}

/**
 * Immutable policy view shared by every policy consumer in one request.
 */
export class ActionPolicySnapshot {
  readonly state: RuntimePolicyState;
  private readonly layers: CompiledLayer[];
  private readonly runtimeLayers: CompiledLayer[];
  private readonly tokenProxyRules?: CompiledRule[];
  private readonly gitGrants: readonly GitGrant[];
  private readonly tokenTriggerRules?: CompiledRule[];
  private readonly allowedConnections: readonly string[];
  /** The only scope this request may read; every request without a scoped token sees only unscoped connections. */
  readonly within: ScopeFilter;

  constructor(deployment: PolicyRules, runtime: PolicyRules, token?: TokenPolicy, updatedAt?: string) {
    this.gitGrants = (token?.allowedGit ?? []).map((grant) => ({ ...grant }));
    this.within = { scope: token?.scope };
    const deploymentRules = immutablePolicyRules(deployment);
    const runtimeRules = immutablePolicyRules(runtime);
    this.state = Object.freeze({ deployment: deploymentRules, runtime: runtimeRules, updatedAt });
    this.runtimeLayers = [compileLayer("deployment", deploymentRules), compileLayer("runtime", runtimeRules)];
    this.layers = [...this.runtimeLayers];
    this.allowedConnections = Object.freeze([...(token?.allowedConnections ?? [])]);
    if (token) {
      const tokenRules = immutablePolicyRules({
        allowedActions: token.allowedActions,
        blockedActions: token.blockedActions,
        allowedProxies: token.allowedProxies,
        blockedProxies: [],
      });
      const tokenLayer = compileLayer("token", tokenRules);
      this.layers.push(tokenLayer);
      this.tokenProxyRules = tokenLayer.allowedProxies;
      this.tokenTriggerRules = (token.allowedTriggers ?? []).map(compileActionRule);
    }
  }

  evaluate(action: Pick<ActionDefinition, "id">): ActionPolicyDecision {
    for (const layer of this.layers) {
      const blocked = layer.blockedActions.find((rule) => rule.matches(action.id));
      if (blocked) {
        return {
          allowed: false,
          code: "action_blocked",
          message: `${action.id} is blocked by the local action policy.`,
          checks: [{ source: layer.source, outcome: "block_match", rule: blocked.pattern }],
        };
      }
    }

    const checks: PolicyCheck[] = [];
    for (const layer of this.layers) {
      if (layer.allowedActions.length === 0) {
        continue;
      }
      const allowed = layer.allowedActions.find((rule) => rule.matches(action.id));
      if (!allowed) {
        return {
          allowed: false,
          code: "action_not_allowed",
          message: `${action.id} is not included in the local action allowlist.`,
          checks: [...checks, { source: layer.source, outcome: "allow_miss" }],
        };
      }
      checks.push({ source: layer.source, outcome: "allow_match", rule: allowed.pattern });
    }

    return { allowed: true, checks };
  }

  evaluateProxy(service: string): ActionPolicyDecision {
    for (const layer of this.runtimeLayers) {
      const blocked = layer.blockedProxies.find((rule) => rule.matches(service));
      if (blocked) {
        return {
          allowed: false,
          code: "proxy_blocked",
          message: `${service} proxy is blocked by the local proxy policy.`,
          checks: [{ source: layer.source, outcome: "block_match", rule: blocked.pattern }],
        };
      }
    }

    const checks: PolicyCheck[] = [];
    for (const layer of this.runtimeLayers) {
      if (layer.allowedProxies.length === 0) {
        continue;
      }
      const allowed = layer.allowedProxies.find((rule) => rule.matches(service));
      if (!allowed) {
        return {
          allowed: false,
          code: "proxy_not_allowed",
          message: `${service} proxy is not included in the local proxy allowlist.`,
          checks: [...checks, { source: layer.source, outcome: "allow_miss" }],
        };
      }
      checks.push({ source: layer.source, outcome: "allow_match", rule: allowed.pattern });
    }

    if (this.tokenProxyRules) {
      const allowed = this.tokenProxyRules.find((rule) => rule.matches(service));
      if (!allowed) {
        return {
          allowed: false,
          code: "proxy_not_allowed",
          message: `${service} proxy is not granted to this runtime token.`,
          checks: [...checks, { source: "token", outcome: "allow_miss" }],
        };
      }
      checks.push({ source: "token", outcome: "allow_match", rule: allowed.pattern });
    }

    return { allowed: true, checks };
  }

  private evaluateProtocol(id: string, kind: "git" | "trigger"): ActionPolicyDecision {
    const label = kind === "git" ? "Git" : "Trigger";
    const checks: PolicyCheck[] = [];
    for (const layer of this.runtimeLayers) {
      const blocked = (kind === "git" ? layer.blockedGit : layer.blockedTriggers).find((rule) => rule.matches(id));
      if (blocked)
        return {
          allowed: false,
          code: `${kind}_blocked`,
          message: `${id} is blocked by the ${label} policy.`,
          checks: [{ source: layer.source, outcome: "block_match", rule: blocked.pattern }],
        };
    }
    for (const layer of this.runtimeLayers) {
      const allowed = kind === "git" ? layer.allowedGit : layer.allowedTriggers;
      if (allowed.length === 0) continue;
      const match = allowed.find((rule) => rule.matches(id));
      if (!match)
        return {
          allowed: false,
          code: `${kind}_not_allowed`,
          message: `${id} is not included in the ${label} allowlist.`,
          checks: [...checks, { source: layer.source, outcome: "allow_miss" }],
        };
      checks.push({ source: layer.source, outcome: "allow_match", rule: match.pattern });
    }
    return { allowed: true, checks };
  }

  evaluateGit(service: string, request: GitGrant): ActionPolicyDecision {
    const id = `${service}.${request.access}`;
    const decision = this.evaluateProtocol(id, "git");
    if (!decision.allowed) return decision;
    const grant = this.gitGrants.find(
      (grant) =>
        grant.connectionId === request.connectionId &&
        grant.repository === request.repository &&
        (grant.access === "write" || grant.access === request.access),
    );
    if (!grant)
      return {
        allowed: false,
        code: "git_not_allowed",
        message: `${id} is not granted for this repository.`,
        checks: [...decision.checks, { source: "token", outcome: "allow_miss" }],
      };
    return {
      allowed: true,
      checks: [...decision.checks, { source: "token", outcome: "allow_match", rule: grant.repository }],
    };
  }

  evaluateTrigger(id: string): ActionPolicyDecision {
    const decision = this.evaluateProtocol(id, "trigger");
    if (!decision.allowed) return decision;
    const { checks } = decision;
    if (this.tokenTriggerRules) {
      const match = this.tokenTriggerRules.find((rule) => rule.matches(id));
      if (!match)
        return {
          allowed: false,
          code: "trigger_not_allowed",
          message: `${id} is not granted to this runtime token.`,
          checks: [...checks, { source: "token", outcome: "allow_miss" }],
        };
      checks.push({ source: "token", outcome: "allow_match", rule: match.pattern });
    }
    return { allowed: true, checks };
  }

  /** Scope isolation sits before the allowlist and cannot be widened by it. */
  evaluateConnection(connection?: ConnectionGrantTarget): ActionPolicyDecision {
    const connectionId = connection?.id;
    if (connection && connection.scope !== this.within.scope)
      return {
        allowed: false,
        code: "connection_not_allowed",
        message: "The selected connection is not granted to this runtime token.",
        checks: [{ source: "token", outcome: "allow_miss" }],
      };
    if (this.allowedConnections.length === 0) {
      return { allowed: true, checks: [] };
    }

    if (connectionId && this.allowedConnections.includes(connectionId)) {
      return {
        allowed: true,
        checks: [{ source: "token", outcome: "allow_match", rule: connectionId }],
      };
    }

    return {
      allowed: false,
      code: "connection_not_allowed",
      message: connectionId
        ? `${connectionId} connection is not granted to this runtime token.`
        : "The selected connection is not granted to this runtime token.",
      checks: [{ source: "token", outcome: "allow_miss" }],
    };
  }
}

/**
 * Deployment execution policy used to construct request-scoped policy snapshots.
 */
export class ActionPolicyService {
  readonly rules: PolicyRules;

  constructor(config: ActionPolicyConfig = {}) {
    this.rules = policyRules(config);
  }

  createSnapshot(
    runtime: PolicyRules = emptyPolicyRules(),
    token?: TokenPolicy,
    updatedAt?: string,
  ): ActionPolicySnapshot {
    return new ActionPolicySnapshot(this.rules, runtime, token, updatedAt);
  }
}

export function emptyPolicyRules(): PolicyRules {
  return {
    allowedActions: [],
    blockedActions: [],
    allowedProxies: [],
    blockedProxies: [],
    allowedTriggers: [],
    allowedGit: [],
    blockedTriggers: [],
    blockedGit: [],
  };
}

export function parseActionPolicyList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function policyRules(config: ActionPolicyConfig): PolicyRules {
  return immutablePolicyRules({
    allowedActions: config.allowedActions ?? [],
    blockedActions: config.blockedActions ?? [],
    allowedProxies: config.allowedProxies ?? [],
    blockedProxies: config.blockedProxies ?? [],
    allowedTriggers: config.allowedTriggers ?? [],
    allowedGit: config.allowedGit ?? [],
    blockedTriggers: config.blockedTriggers ?? [],
    blockedGit: config.blockedGit ?? [],
  });
}

function immutablePolicyRules(rules: PolicyRules): PolicyRules {
  const immutable = {
    allowedActions: [...rules.allowedActions],
    blockedActions: [...rules.blockedActions],
    allowedProxies: [...rules.allowedProxies],
    blockedProxies: [...rules.blockedProxies],
    allowedTriggers: [...(rules.allowedTriggers ?? [])],
    allowedGit: [...(rules.allowedGit ?? [])],
    blockedTriggers: [...(rules.blockedTriggers ?? [])],
    blockedGit: [...(rules.blockedGit ?? [])],
  };
  Object.freeze(immutable.allowedActions);
  Object.freeze(immutable.blockedActions);
  Object.freeze(immutable.allowedProxies);
  Object.freeze(immutable.blockedProxies);
  Object.freeze(immutable.allowedTriggers);
  Object.freeze(immutable.allowedGit);
  Object.freeze(immutable.blockedTriggers);
  Object.freeze(immutable.blockedGit);
  return Object.freeze(immutable);
}

function compileLayer(source: PolicySource, rules: PolicyRules): CompiledLayer {
  return {
    source,
    allowedActions: rules.allowedActions.map(compileActionRule),
    blockedActions: rules.blockedActions.map(compileActionRule),
    allowedProxies: rules.allowedProxies.map(compileProxyRule),
    blockedProxies: rules.blockedProxies.map(compileProxyRule),
    allowedTriggers: (rules.allowedTriggers ?? []).map(compileActionRule),
    allowedGit: (rules.allowedGit ?? []).map(compileActionRule),
    blockedTriggers: (rules.blockedTriggers ?? []).map(compileActionRule),
    blockedGit: (rules.blockedGit ?? []).map(compileActionRule),
  };
}

function compileActionRule(pattern: string): CompiledRule {
  if (pattern === "*") {
    return { pattern, matches: () => true };
  }
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -1);
    return { pattern, matches: (actionId) => actionId.startsWith(prefix) };
  }
  return { pattern, matches: (actionId) => actionId === pattern };
}

function compileProxyRule(pattern: string): CompiledRule {
  return { pattern, matches: pattern === "*" ? () => true : (service) => service === pattern };
}
