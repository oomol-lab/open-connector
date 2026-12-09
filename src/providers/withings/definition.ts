import type { ProviderDefinition } from "../../core/types.ts";

import { withingsActions } from "./actions.ts";
import { withingsTokenUrl } from "./constants.ts";

const service = "withings";

/**
 * Withings scopes are comma-separated, not space-separated. `user.info` is not
 * requested for its own sake: the legacy profile webservice used by
 * `get_user_info` and the credential validator is served under it, so it is a
 * `requiredScopes` entry that is added to every authorization request.
 */
const withingsOauthScopes: string[] = ["user.metrics", "user.activity"];

export const provider: ProviderDefinition = {
  service,
  displayName: "Withings",
  description:
    "Read measured weight, body composition, and daily activity from Withings scales and trackers for the connected account.",
  categories: ["Data"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://account.withings.com/oauth2_user/authorize2",
      // The token endpoint is a webservice on the API host and requires
      // `action=requesttoken`; provider-local runtime `oauth` handles both grants.
      tokenUrl: withingsTokenUrl,
      scopes: withingsOauthScopes,
      requiredScopes: ["user.info"],
      scopeSeparator: ",",
      tokenEndpointAuthMethod: "client_secret_post",
      clientSetup: {
        docsUrl: "https://developer.withings.com/dashboard/",
        steps: [
          "Sign in to the Withings Developer Dashboard with the Withings account that will own the application, and create a new application.",
          "Set the application's Callback URL to the redirect URI shown below; Withings requires an exact match, and the authorization code expires 30 seconds after the user is redirected back, so complete the connection immediately.",
          "Enable the user.metrics, user.activity, and user.info scopes for the application, because the runtime requests all three.",
          "Copy the Client ID and Client Secret Withings generates into the fields below.",
        ],
      },
    },
  ],
  homepageUrl: "https://www.withings.com",
  actions: withingsActions,
};
