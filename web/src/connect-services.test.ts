import type { AuthDefinition, OAuthConfig, ProviderDefinition } from "./model";

import { expect, it } from "vitest";
import { listConnectableGroups, permissionOf, selectedServices } from "./connect-services";

const google = "https://oauth2.googleapis.com/token";
const microsoft = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token";

function service(name: string, auth: Partial<Extract<AuthDefinition, { type: "oauth2" }>> = {}): ProviderDefinition {
  return {
    service: name,
    displayName: name,
    categories: [],
    authTypes: ["oauth2"],
    auth: [{ type: "oauth2", scopes: [`${name}.read`, `${name}.write`, "openid"], ...auth }],
    actions: [],
  };
}

function app(name: string, clientId: string, tokenUrl: string, config: Partial<OAuthConfig> = {}): OAuthConfig {
  return {
    service: name,
    configured: true,
    clientId,
    auth: { sharedAuthorization: tokenUrl === google ? "google-workspace-v1" : undefined },
    ...config,
  };
}

function groupNames(providers: string[], oauthConfigs: OAuthConfig[]): [string | undefined, string[]][] {
  return listConnectableGroups({ providers: providers.map((name) => service(name)), oauthConfigs }).map((group) => [
    group.vendor,
    group.services.map((item) => item.provider.service),
  ]);
}

it("shows declared candidates without inferring client compatibility", () => {
  expect(
    groupNames(
      ["gmail", "drive", "photos", "outlook", "excel", "teams", "jira", "confluence"],
      [
        app("gmail", "app", google),
        app("drive", "app", google),
        app("photos", "another-app", google),
        app("outlook", "entra", microsoft, { extra: { tenant: "common" } }),
        app("excel", "entra", microsoft, { extra: { tenant: "common" } }),
        app("teams", "entra", microsoft, { extra: { tenant: "organizations" } }),
        app("jira", "atlassian", "https://auth.example.com/token"),
        app("confluence", "atlassian", "https://auth.example.com/token"),
      ],
    ),
  ).toEqual([
    ["Google", ["drive", "gmail", "photos"]],
    [undefined, ["confluence", "excel", "jira", "outlook", "teams"]],
  ]);
});

it("leaves out services that cannot start a local sign-in", () => {
  expect(
    groupNames(
      ["gmail", "drive", "ads", "docs"],
      [
        app("gmail", "app", google),
        app("drive", "app", google, { configured: false }),
        app("ads", "app", google, { missingFields: ["developerToken"] }),
        app("docs", "app", google, {
          oauthSource: { mode: "saas", managedProjectId: "1", projectId: "1", providerConfigId: "1" },
        }),
      ],
    ),
  ).toEqual([[undefined, ["gmail"]]]);
});

it("requests the selected permissions with the basic ones, and nothing for other services", () => {
  const groups = listConnectableGroups({
    providers: [service("gmail"), service("drive"), service("notion", { scopes: [] })],
    oauthConfigs: [
      app("gmail", "app", google),
      app("drive", "app", google, { effectiveScopes: ["drive.read", "openid"] }),
      app("notion", "app", "https://api.example.com/token"),
    ],
  });
  expect(selectedServices(groups, new Set())).toEqual([]);
  expect(groups.flatMap((group) => group.services.map((item) => item.permissions.write.length))).toEqual([0, 1, 1]);
  expect(
    selectedServices(
      groups,
      new Set([permissionOf("drive", "drive.read"), ...groups[1]!.services[0]!.permissions.write]),
    ),
  ).toEqual([
    { service: "drive", authorizationOptionIds: ["openid", "drive.read"] },
    { service: "notion", authorizationOptionIds: undefined },
  ]);
});
