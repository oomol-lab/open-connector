import type { OAuthAuthorizationOption, ProviderDefinition } from "../../core/types.ts";

import { slackActions } from "./actions.ts";
import { slackUserOAuthScopes } from "./scopes.ts";
import { snapshot as triggerSnapshot0_0 } from "./trigger-on-message-posted.definition.ts";
import { triggerPermissions } from "./trigger-permissions.ts";

const service = "slack";
const slackAuthorizationOptions: OAuthAuthorizationOption[] = [
  {
    id: "search:read",
    label: "Search messages (legacy)",
    description:
      "Enables search_messages for self-managed internal Slack apps. This legacy scope is restricted for Marketplace apps; Real-time Search scopes enable search_context instead.",
    risk: "sensitive",
  },
  {
    id: "search:read.public",
    label: "Search public channels",
    description:
      "Enables search_context in public channels for internal apps and apps listed in the Slack Marketplace.",
    risk: "sensitive",
  },
  {
    id: "search:read.private",
    label: "Search private channels",
    description:
      "Extends search_context to private channels you can access. Requires search:read.public and your consent in Slack.",
    risk: "sensitive",
  },
];

/**
 * User-authorized Slack provider backed by the Slack Web API.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "Slack",
  description:
    "Slack as the signed-in user: reads, searches and posts as them. A pasted bot token acts as that bot and cannot search. For bot posts and events, use Slack Bot.",
  categories: ["Communication", "Productivity"],
  authTypes: ["oauth2", "api_key"],
  auth: [
    {
      type: "oauth2",
      requiredScopes: ["channels:read"],
      authorizationUrl: "https://slack.com/oauth/v2_user/authorize",
      tokenUrl: "https://slack.com/api/oauth.v2.user.access",
      refreshTokenUrl: "https://slack.com/api/oauth.v2.access",
      scopes: slackUserOAuthScopes,
      scopeSeparator: ",",
      tokenEndpointAuthMethod: "client_secret_post",
      authorizationOptions: slackAuthorizationOptions,
    },
    {
      type: "api_key",
      label: "Access token",
      placeholder: "xoxb-... or xoxp-...",
      description:
        "Slack bot or user token used with the Authorization Bearer header. Create a Slack app, install it to the workspace, then copy the bot token or user token from OAuth & Permissions.",
    },
  ],
  homepageUrl: "https://slack.com",
  actions: slackActions,
  triggers: [triggerSnapshot0_0],
  triggerPermissions,
};
