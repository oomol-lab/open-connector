import type { ProviderDefinition } from "../../core/types.ts";

import { sharePointActions } from "./actions.ts";
import { sharePointOAuthScopes, sharePointProviderScopes } from "./scopes.ts";

const service = "sharepoint";

/**
 * SharePoint provider backed by Microsoft Graph, acting as the signed-in user.
 */
export const provider: ProviderDefinition = {
  service,
  displayName: "SharePoint",
  description:
    "SharePoint sites, document libraries and lists as the signed-in work or school account. For personal files, use OneDrive.",
  categories: ["Storage", "Productivity"],
  authTypes: ["oauth2"],
  auth: [
    {
      type: "oauth2",
      requiredScopes: [sharePointProviderScopes.userRead, sharePointProviderScopes.offlineAccess],
      authorizationUrl: "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token",
      scopes: sharePointOAuthScopes,
      authorizationOptions: [
        {
          id: sharePointProviderScopes.filesReadWriteAll,
          label: "Read Excel workbooks",
          description:
            "Microsoft documents its Excel endpoints for file permissions only. Add this to read worksheets and tables of workbooks stored in document libraries. It covers every file you can access.",
          risk: "sensitive",
        },
        {
          id: sharePointProviderScopes.sitesManageAll,
          label: "Create lists",
          description:
            "Required to create lists. It also allows changing and deleting lists in every site you can manage, and usually needs approval from an administrator.",
          risk: "sensitive",
        },
      ],
      tokenEndpointAuthMethod: "client_secret_post",
      pkce: {
        method: "S256",
      },
      authorizationParams: {
        response_mode: "query",
      },
      clientConfigFields: [
        {
          key: "tenant",
          label: "Tenant",
          inputType: "text",
          required: true,
          secret: false,
          defaultValue: "organizations",
          placeholder: "organizations",
          description:
            "The Microsoft identity platform tenant segment to use: organizations for any work or school account, or a specific tenant ID.",
        },
      ],
      clientSetup: {
        docsUrl: "https://learn.microsoft.com/entra/identity-platform/quickstart-register-app",
        steps: [
          "Register an application in the Microsoft Entra admin center that supports work or school accounts.",
          "Add the Callback URL shown below as a Web redirect URI.",
          "Add the delegated Microsoft Graph permissions User.Read, offline_access, Sites.Read.All and Sites.ReadWrite.All.",
          "Add Files.ReadWrite.All to read Excel workbooks and Sites.Manage.All to create lists, if you plan to select those extra permissions.",
          "Create a client secret and copy its value together with the Application (client) ID into the fields below.",
          "Ask a Microsoft 365 administrator to grant consent when your organization does not let users approve these permissions.",
        ],
      },
    },
  ],
  homepageUrl: "https://www.microsoft.com/microsoft-365/sharepoint/collaboration",
  actions: sharePointActions,
};
