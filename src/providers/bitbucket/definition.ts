import type { ProviderDefinition } from "../../core/types.ts";

import { bitbucketActions } from "./actions.ts";
import { snapshot } from "./trigger-on-repo-event.definition.ts";
import { triggerPermissions } from "./trigger-permissions.ts";

export const provider: ProviderDefinition = {
  service: "bitbucket",
  triggers: [snapshot],
  triggerPermissions,
  displayName: "Bitbucket",
  description:
    "Bitbucket Cloud (bitbucket.org): manage repositories, pull requests, issues and Pipelines, plus a repository event trigger. For a self-hosted instance, use Bitbucket Data Center.",
  categories: ["Developer Tools"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://bitbucket.org/site/oauth2/authorize",
      tokenUrl: "https://bitbucket.org/site/oauth2/access_token",
      scopes: [
        "account",
        "project",
        "repository",
        "repository:write",
        "repository:delete",
        "pullrequest",
        "pullrequest:write",
        "issue",
        "issue:write",
        "snippet",
        "pipeline",
        "pipeline:write",
        "pipeline:variable",
        "runner",
        "webhook",
      ],
      tokenEndpointAuthMethod: "client_secret_basic",
    },
  ],
  homepageUrl: "https://bitbucket.org",
  actions: bitbucketActions,
};
