import { expect, it } from "vitest";
import { oauthScopeAccess, optionalOAuthScopes } from "./oauth-scope-access";

it.each([
  ["openid", "basic"],
  ["offline_access", "basic"],
  ["User.Read", "basic"],
  ["user:email", "basic"],
  ["identity", "basic"],
  ["account_info.read", "basic"],
  ["https://www.googleapis.com/auth/gmail.readonly", "read"],
  ["https://www.googleapis.com/auth/devstorage.read_only", "read"],
  ["Mail.Read", "read"],
  ["channels:history", "read"],
  ["read:jira-work", "read"],
  ["listings_r", "read"],
  ["https://www.googleapis.com/auth/drive", "write"],
  ["https://www.googleapis.com/auth/devstorage.read_write", "write"],
  ["Files.ReadWrite", "write"],
  ["rw_organization_admin", "write"],
  ["repo", "write"],
  ["content:read_publish", "write"],
  ["read_and_upload_files", "write"],
])("classifies %s as %s", (scope, access) => {
  expect(oauthScopeAccess(scope)).toBe(access);
});

it("never offers required or sign-in scopes", () => {
  expect(optionalOAuthScopes(["user:read", "posts:read", "posts:write", "offline_access"], ["user:read"])).toEqual({
    read: ["posts:read"],
    write: ["posts:write"],
  });
});
