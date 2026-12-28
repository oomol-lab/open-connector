import { describe, expect, it } from "vitest";
import { policyRuleListMaxItems, policyRuleMaxBytes, readRuntimePolicyRules, readTokenPolicy } from "./policy-input.ts";

describe("policy input", () => {
  it("trims and stably deduplicates complete Runtime policy rules", () => {
    expect(
      readRuntimePolicyRules({
        allowedActions: [" github.* ", "github.*", "github.create_issue"],
        blockedActions: [],
        allowedProxies: [" github ", "github"],
        blockedProxies: ["*"],
      }),
    ).toEqual({
      allowedTriggers: [],
      allowedGit: [],
      blockedTriggers: [],
      blockedGit: [],
      allowedActions: ["github.*", "github.create_issue"],
      blockedActions: [],
      allowedProxies: ["github"],
      blockedProxies: ["*"],
    });
  });

  it("allows omitted token rules only during creation", () => {
    expect(readTokenPolicy({}, true)).toEqual({
      allowedTriggers: [],
      allowedGit: [],
      allowedActions: [],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: [],
    });
    expect(() => readTokenPolicy({})).toThrow("allowedActions must be an array of strings");
  });

  it("treats omitted and empty allowedConnections as unrestricted on create", () => {
    expect(readTokenPolicy({ allowedActions: [], blockedActions: [], allowedProxies: [] }, true)).toEqual({
      allowedTriggers: [],
      allowedGit: [],
      allowedActions: [],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: [],
    });
    expect(
      readTokenPolicy({ allowedActions: [], blockedActions: [], allowedProxies: [], allowedConnections: [] }),
    ).toEqual({
      allowedTriggers: [],
      allowedGit: [],
      allowedActions: [],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: [],
    });
  });

  it("requires allowedConnections on update so a PUT cannot drop an existing grant", () => {
    expect(() => readTokenPolicy({ allowedActions: [], blockedActions: [], allowedProxies: [] })).toThrow(
      "allowedConnections must be an array of strings",
    );
  });

  it("trims and stably deduplicates allowed connection IDs", () => {
    expect(
      readTokenPolicy({
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [" connection-work ", "connection-work", "01J0CONNECTIONPERSONAL"],
      }),
    ).toEqual({
      allowedTriggers: [],
      allowedGit: [],
      allowedActions: [],
      blockedActions: [],
      allowedProxies: [],
      allowedConnections: ["connection-work", "01J0CONNECTIONPERSONAL"],
    });
  });

  it.each(["", " "])("rejects empty allowedConnections value %s", (connectionId) => {
    expect(() =>
      readTokenPolicy({
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: [connectionId],
      }),
    ).toThrow(/empty/);
  });

  it("enforces allowedConnections item and UTF-8 byte limits", () => {
    const connectionIds = Array.from({ length: policyRuleListMaxItems + 1 }, (_, index) => `connection-${index}`);
    expect(() =>
      readTokenPolicy({
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: connectionIds,
      }),
    ).toThrow(`more than ${policyRuleListMaxItems}`);
    expect(() =>
      readTokenPolicy({
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        allowedConnections: ["a".repeat(policyRuleMaxBytes + 1)],
      }),
    ).toThrow(`${policyRuleMaxBytes} UTF-8 bytes`);
  });

  it.each(["github*", "github.*.issues", "github.", ".create_issue", "github create_issue"])(
    "rejects invalid action rule %s",
    (rule) => {
      expect(() => readTokenPolicy({ allowedActions: [rule], blockedActions: [], allowedProxies: [] })).toThrow(
        "contains an invalid action rule",
      );
    },
  );

  it("accepts exact Git grants and rejects ambiguous paths or unknown operations", () => {
    const grant = { connectionId: "work", repository: "acme/demo", access: "read" };
    expect(readTokenPolicy({ allowedGit: [grant] }, true).allowedGit).toEqual([grant]);
    for (const repository of [
      "*",
      "acme/*",
      "acme/../other",
      "acme//demo",
      "acme%2Fdemo",
      "https://example.com/project",
    ]) {
      expect(() => readTokenPolicy({ allowedGit: [{ ...grant, repository }] }, true)).toThrow("allowedGit");
    }
    expect(() => readTokenPolicy({ allowedGit: [{ ...grant, access: "push" }] }, true)).toThrow("allowedGit");
    expect(() =>
      readRuntimePolicyRules({
        allowedActions: [],
        blockedActions: [],
        allowedProxies: [],
        blockedProxies: [],
        blockedGit: ["github.push"],
      }),
    ).toThrow("invalid Git rule");
  });

  it("rejects invalid proxy wildcards", () => {
    expect(() =>
      readRuntimePolicyRules({
        allowedActions: [],
        blockedActions: [],
        allowedProxies: ["git*"],
        blockedProxies: [],
      }),
    ).toThrow("contains an invalid proxy rule");
    expect(() => readTokenPolicy({ allowedActions: [], blockedActions: [], allowedProxies: ["git*"] })).toThrow(
      "contains an invalid proxy rule",
    );
    expect(() =>
      readTokenPolicy({ allowedActions: [], blockedActions: [], allowedProxies: [], blockedProxies: ["github"] }),
    ).toThrow("does not support proxy block rules");
  });

  it("enforces normalized item and UTF-8 byte limits", () => {
    const rules = Array.from({ length: policyRuleListMaxItems + 1 }, (_, index) => `github.action_${index}`);
    expect(() => readTokenPolicy({ allowedActions: rules, blockedActions: [], allowedProxies: [] })).toThrow(
      `more than ${policyRuleListMaxItems}`,
    );
    expect(() =>
      readTokenPolicy({
        allowedActions: [`github.${"界".repeat(policyRuleMaxBytes)}`],
        blockedActions: [],
        allowedProxies: [],
      }),
    ).toThrow(`${policyRuleMaxBytes} UTF-8 bytes`);
  });
});
