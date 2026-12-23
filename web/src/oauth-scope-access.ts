/** What a permission allows. `basic` only identifies the account or keeps it signed in. */
export type OAuthScopeAccess = "basic" | "read" | "write";

/** Permissions the user can leave out of a request. */
export interface OptionalOAuthScopes {
  read: string[];
  write: string[];
}

/** Scopes that only identify the account or keep it signed in. Checking a new connection needs them. */
const basicScopes = new Set([
  "openid",
  "email",
  "profile",
  "offline",
  "offline_access",
  "offline.access",
  "refresh_token",
  "User.Read",
  "user:email",
  "identity",
  "user_info",
  "USER_INFO",
  "account_info.read",
  "current_user:read",
  "me:read",
  "profile:read",
  "users_read",
  "https://api.ebay.com/oauth/api_scope/commerce.identity.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);
const writeWord =
  /^(write|readwrite|rw|manage|edit|modify|admin|create|add|update|delete|remove|send|post|publish|reply|upload|import|invite|approve|execute|run|control|full)$/;
const readWord = /^(read|readonly|r|search|history|retrieve)$/;

/**
 * Classifies a scope by its name, because providers publish no machine-readable access level. A name that does not
 * clearly say read-only counts as `write`, so choosing only read permissions never grants more than reading.
 */
export function oauthScopeAccess(scope: string): OAuthScopeAccess {
  if (basicScopes.has(scope)) return "basic";
  const words = scope
    .replace(/^https?:\/\/[^/]+\//, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/);
  return words.some((word) => readWord.test(word)) && !words.some((word) => writeWord.test(word)) ? "read" : "write";
}

export function optionalOAuthScopes(scopes: string[], requiredScopes: string[] = []): OptionalOAuthScopes {
  const withAccess = (access: OAuthScopeAccess): string[] =>
    scopes.filter((scope) => !requiredScopes.includes(scope) && oauthScopeAccess(scope) === access);
  return { read: withAccess("read"), write: withAccess("write") };
}
