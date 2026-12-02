import type { ProviderDefinition } from "../../core/types.ts";

import { linkedinCommunityActions } from "./actions.ts";
export const provider: ProviderDefinition = {
  service: "linkedin_community",
  displayName: "LinkedIn Community Management",
  categories: ["Social", "Marketing"],
  homepageUrl: "https://www.linkedin.com",
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization",
      tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
      tokenEndpointAuthMethod: "client_secret_post",
      requiredScopes: ["r_basicprofile"],
      scopes: [
        "r_basicprofile",
        "rw_organization_admin",
        "r_organization_social",
        "w_organization_social",
        "r_organization_social_feed",
        "w_organization_social_feed",
        "w_member_social",
        "w_member_social_feed",
      ],
    },
  ],
  actions: linkedinCommunityActions,
};
