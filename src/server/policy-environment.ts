import type { PolicyRules } from "../core/action-policy.ts";

import { parseActionPolicyList } from "../core/action-policy.ts";

export interface PolicyEnvironment {
  OOMOL_CONNECT_ALLOWED_ACTIONS?: string;
  OOMOL_CONNECT_BLOCKED_ACTIONS?: string;
  OOMOL_CONNECT_ALLOWED_PROXIES?: string;
  OOMOL_CONNECT_BLOCKED_PROXIES?: string;
  OOMOL_CONNECT_ALLOWED_TRIGGERS?: string;
  OOMOL_CONNECT_BLOCKED_TRIGGERS?: string;
  OOMOL_CONNECT_ALLOWED_GIT?: string;
  OOMOL_CONNECT_BLOCKED_GIT?: string;
}

export function readPolicyEnvironment(env: PolicyEnvironment): PolicyRules {
  return {
    allowedActions: parseActionPolicyList(env.OOMOL_CONNECT_ALLOWED_ACTIONS),
    blockedActions: parseActionPolicyList(env.OOMOL_CONNECT_BLOCKED_ACTIONS),
    allowedProxies: parseActionPolicyList(env.OOMOL_CONNECT_ALLOWED_PROXIES),
    blockedProxies: parseActionPolicyList(env.OOMOL_CONNECT_BLOCKED_PROXIES),
    allowedTriggers: parseActionPolicyList(env.OOMOL_CONNECT_ALLOWED_TRIGGERS),
    blockedTriggers: parseActionPolicyList(env.OOMOL_CONNECT_BLOCKED_TRIGGERS),
    allowedGit: parseActionPolicyList(env.OOMOL_CONNECT_ALLOWED_GIT),
    blockedGit: parseActionPolicyList(env.OOMOL_CONNECT_BLOCKED_GIT),
  };
}
