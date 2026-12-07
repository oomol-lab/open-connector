import type { ProviderDefinition } from "../../core/types.ts";

import { bitbucketDataCenterActions } from "./actions.ts";
import { snapshot } from "./trigger-on-repo-event.definition.ts";
import { triggerPermissions } from "./trigger-permissions.ts";

/**
 * Bitbucket Data Center provider backed by the REST API of a self-hosted instance.
 */
export const provider: ProviderDefinition = {
  service: "bitbucket_data_center",
  triggers: [snapshot],
  triggerPermissions,
  displayName: "Bitbucket Data Center",
  description:
    "Self-hosted Bitbucket Data Center: read code, review pull requests, and report build and scan results, plus a repository event trigger. For bitbucket.org, use Bitbucket.",
  categories: ["Developer Tools"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "HTTP access token",
      placeholder: "BITBUCKET_HTTP_ACCESS_TOKEN",
      description:
        "A personal, project, or repository HTTP access token. Repository read permission covers reading; pull request actions need repository write. Atlassian documents that tokens cannot merge pull requests: to merge, enter the account password here and fill in the username. See https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html.",
      extraFields: [
        {
          key: "baseUrl",
          label: "Instance URL",
          inputType: "text",
          required: true,
          secret: false,
          placeholder: "https://bitbucket.example.com",
          description:
            "Root URL of the Bitbucket Data Center instance, including its context path if it has one. Private/overlay targets (RFC 1918, Tailscale, NetBird, private hostnames) and plain HTTP require the self-hosted runtime to enable OOMOL_CONNECT_ALLOW_PRIVATE_NETWORK.",
        },
        {
          key: "username",
          label: "Username",
          inputType: "text",
          required: false,
          secret: false,
          placeholder: "jcitizen",
          description:
            "Bitbucket username that owns a personal token or password. Leave empty for a project or repository token.",
        },
      ],
    },
  ],
  homepageUrl: "https://www.atlassian.com/software/bitbucket/enterprise",
  actions: bitbucketDataCenterActions,
};
