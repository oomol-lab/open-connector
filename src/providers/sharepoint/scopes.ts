export const sharePointProviderScopes = {
  userRead: "User.Read",
  offlineAccess: "offline_access",
  sitesReadAll: "Sites.Read.All",
  sitesReadWriteAll: "Sites.ReadWrite.All",
  sitesManageAll: "Sites.Manage.All",
  filesReadWriteAll: "Files.ReadWrite.All",
} as const;

/** `Sites.Read.All` sits beside `Sites.ReadWrite.All` so a read-only client can leave the write scope out. */
export const sharePointOAuthScopes: string[] = [
  sharePointProviderScopes.userRead,
  sharePointProviderScopes.offlineAccess,
  sharePointProviderScopes.sitesReadAll,
  sharePointProviderScopes.sitesReadWriteAll,
];
