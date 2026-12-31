export const outlookProviderScopes = {
  userRead: "User.Read",
  mailReadWrite: "Mail.ReadWrite",
  mailSend: "Mail.Send",
  mailboxSettingsReadWrite: "MailboxSettings.ReadWrite",
  mailRead: "Mail.Read",
  mailReadBasic: "Mail.ReadBasic",
  mailboxSettingsRead: "MailboxSettings.Read",
  offlineAccess: "offline_access",
} as const;

// Reading the mailbox — the profile, the root folders, the message list and one
// message — needs Mail.Read, the read-only permission Microsoft Graph documents
// for GET /me/mailFolders and GET /me/messages (Mail.ReadWrite is its write
// superset; Mail.ReadBasic omits the body). A host that requests Mail.Read
// instead of Mail.ReadWrite can therefore run these mailbox read actions.
export const outlookReadScopes: string[] = [outlookProviderScopes.userRead, outlookProviderScopes.mailRead];
export const outlookWriteScopes: string[] = [outlookProviderScopes.mailReadWrite];
export const outlookSendScopes: string[] = [outlookProviderScopes.mailSend];
export const outlookSettingsReadScopes: string[] = [outlookProviderScopes.mailboxSettingsRead];
export const outlookSettingsWriteScopes: string[] = [outlookProviderScopes.mailboxSettingsReadWrite];
// Declare both read-only alternatives so hosts can request them instead of
// their read/write supersets without adding new capabilities to the default grant.
export const outlookOAuthScopes: string[] = [
  outlookProviderScopes.userRead,
  outlookProviderScopes.mailRead,
  outlookProviderScopes.mailReadWrite,
  outlookProviderScopes.mailSend,
  outlookProviderScopes.mailboxSettingsRead,
  outlookProviderScopes.mailboxSettingsReadWrite,
  outlookProviderScopes.offlineAccess,
];
