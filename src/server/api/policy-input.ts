import type { GitGrant, PolicyRules, TokenPolicy } from "../../core/action-policy.ts";
import type { JsonRequestBody } from "./http-utils.ts";

import { Buffer } from "node:buffer";
import { optionalRecord, optionalString, requiredStringArray } from "../../core/cast.ts";
import { gitRepositoryPattern } from "../git/smart-http.ts";
import { HttpRequestError } from "./http-utils.ts";

export const policyRequestMaxBytes: number = 256 * 1024;
export const policyRuleMaxBytes: number = 256;
export const policyRuleListMaxItems: number = 128;

function readGitGrants(value: unknown): GitGrant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > policyRuleListMaxItems) {
    throw invalidInput(`allowedGit must be an array of at most ${policyRuleListMaxItems} grants.`);
  }
  return value.map((item) => {
    const grant = optionalRecord(item);
    if (!grant || Object.keys(grant).some((key) => !["connectionId", "repository", "access"].includes(key))) {
      throw invalidInput("allowedGit entries must contain only connectionId, repository and access.");
    }
    const connectionId = optionalString(grant.connectionId);
    if (!connectionId || Buffer.byteLength(connectionId) > policyRuleMaxBytes) {
      throw invalidInput("allowedGit requires a valid connectionId.");
    }
    const repository = optionalString(grant.repository);
    if (!repository || repository.length > policyRuleMaxBytes || !gitRepositoryPattern.test(repository)) {
      throw invalidInput("allowedGit requires an exact repository path.");
    }
    const { access } = grant;
    if (access !== "read" && access !== "write") throw invalidInput("allowedGit access must be read or write.");
    return { connectionId, repository, access };
  });
}

export function readRuntimePolicyRules(body: JsonRequestBody): PolicyRules {
  return {
    allowedActions: readRules(body.allowedActions, "allowedActions", "action"),
    blockedActions: readRules(body.blockedActions, "blockedActions", "action"),
    allowedProxies: readRules(body.allowedProxies, "allowedProxies", "proxy"),
    blockedProxies: readRules(body.blockedProxies, "blockedProxies", "proxy"),
    allowedTriggers: readRules(body.allowedTriggers, "allowedTriggers", "action", true),
    blockedTriggers: readRules(body.blockedTriggers, "blockedTriggers", "action", true),
    allowedGit: readRules(body.allowedGit, "allowedGit", "git", true),
    blockedGit: readRules(body.blockedGit, "blockedGit", "git", true),
  };
}

export function readTokenPolicy(body: JsonRequestBody, allowOmitted = false): TokenPolicy {
  if (body.blockedGit !== undefined) throw invalidInput("Token policy does not support Git block rules.");
  if (body.blockedTriggers !== undefined) {
    throw invalidInput("Token policy does not support Trigger block rules.");
  }
  if (body.blockedProxies !== undefined) {
    throw invalidInput("Token policy does not support proxy block rules.");
  }
  return {
    allowedActions: readRules(body.allowedActions, "allowedActions", "action", allowOmitted),
    blockedActions: readRules(body.blockedActions, "blockedActions", "action", allowOmitted),
    allowedProxies: readRules(body.allowedProxies, "allowedProxies", "proxy", allowOmitted),
    allowedConnections: readRules(body.allowedConnections, "allowedConnections", "connection", allowOmitted),
    allowedTriggers: readRules(body.allowedTriggers, "allowedTriggers", "action", true),
    allowedGit: readGitGrants(body.allowedGit),
  };
}

function readRules(
  value: unknown,
  fieldName: string,
  kind: "action" | "proxy" | "connection" | "git",
  allowOmitted = false,
): string[] {
  if (value === undefined && allowOmitted) {
    return [];
  }
  const values = requiredStringArray(value, fieldName, invalidInput);
  const rules = new Set<string>();
  for (const value of values) {
    const rule = value.trim();
    if (!rule) throw invalidInput(`${fieldName} must not contain empty rules.`);
    if (Buffer.byteLength(rule) > policyRuleMaxBytes) {
      throw invalidInput(`${fieldName} rules must not exceed ${policyRuleMaxBytes} UTF-8 bytes.`);
    }
    if (kind !== "connection") assertRuleSyntax(rule, fieldName, kind);
    rules.add(rule);
  }
  if (rules.size > policyRuleListMaxItems) {
    throw invalidInput(`${fieldName} must not contain more than ${policyRuleListMaxItems} rules.`);
  }
  return Array.from(rules);
}

function assertRuleSyntax(rule: string, fieldName: string, kind: "action" | "proxy" | "git"): void {
  if (rule === "*") {
    return;
  }
  if (kind === "git") {
    if (!/^[^\s.*]+\.(read|write|\*)$/.test(rule))
      throw invalidInput(`${fieldName} contains an invalid Git rule: ${rule}.`);
    return;
  }
  if (kind === "proxy") {
    if (rule.includes("*") || /\s/.test(rule)) {
      throw invalidInput(`${fieldName} contains an invalid proxy rule: ${rule}.`);
    }
    return;
  }
  if (/^[^\s.*]+\.\*$/.test(rule)) {
    return;
  }
  const separator = rule.indexOf(".");
  if (rule.includes("*") || /\s/.test(rule) || separator <= 0 || separator === rule.length - 1) {
    throw invalidInput(`${fieldName} contains an invalid action rule: ${rule}.`);
  }
}

function invalidInput(message: string): HttpRequestError {
  return new HttpRequestError("invalid_input", message);
}
