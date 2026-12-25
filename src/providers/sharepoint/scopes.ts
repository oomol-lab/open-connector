export const sharePointProviderScopes = {
  userRead: "User.Read",
  offlineAccess: "offline_access",
  filesRead: "Files.Read",
  filesReadWrite: "Files.ReadWrite",
  sitesReadAll: "Sites.Read.All",
  sitesReadWriteAll: "Sites.ReadWrite.All",
  sitesManageAll: "Sites.Manage.All",
} as const;

/** `Sites.Read.All` sits beside `Sites.ReadWrite.All` so a read-only client can leave the write scope out. */
export const sharePointOAuthScopes: string[] = [
  sharePointProviderScopes.userRead,
  sharePointProviderScopes.offlineAccess,
  sharePointProviderScopes.filesReadWrite,
  sharePointProviderScopes.sitesReadAll,
  sharePointProviderScopes.sitesReadWriteAll,
];
