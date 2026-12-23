import type { OAuth2AuthDefinition } from "../core/types.ts";

/**
 * Vendors that keep earlier refresh tokens valid when a refresh issues a new token, by token endpoint. Several
 * connections can hold a token of these vendors; elsewhere a refresh by one connection may cut off the others. Add an
 * endpoint only when its documentation says so.
 * https://developers.google.com/identity/protocols/oauth2#expiration
 * https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens#token-lifetime
 */
const sharedSignInVendors = new Map([
  ["https://oauth2.googleapis.com/token", "Google"],
  ["https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token", "Microsoft"],
]);

/** The vendor whose services can connect with one sign-in, or undefined when the provider needs its own. */
export function sharedSignInVendor(auth: Pick<OAuth2AuthDefinition, "issuer" | "tokenUrl">): string | undefined {
  return auth.issuer ? undefined : sharedSignInVendors.get(auth.tokenUrl);
}
