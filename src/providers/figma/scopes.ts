/**
 * Scopes requested for OAuth connections. Figma does not let public OAuth apps
 * call the folders:read endpoints, so that scope stays out of the authorization
 * request to keep it publishable:
 * https://developers.figma.com/docs/rest-api/folders-endpoints/
 * Folder metadata uses folder_metadata:read and is available to all OAuth apps.
 * Private OAuth app users who need folder file listing must connect with a
 * personal access token instead.
 */
export const figmaPublicOAuthScopes: string[] = [
  "current_user:read",
  "file_metadata:read",
  "file_content:read",
  "file_versions:read",
  "file_comments:read",
  "file_comments:write",
  "library_content:read",
  "library_assets:read",
  "file_dev_resources:read",
  "file_dev_resources:write",
  "folder_metadata:read",
];
