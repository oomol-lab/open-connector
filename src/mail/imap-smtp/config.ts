export const mailImapPort: number = 993;
export const mailSmtpPort: number = 465;
export const mailMessageFetchByteLimit: number = 5 * 1024 * 1024;
export const mailAttachmentDownloadByteLimit: number = 25 * 1024 * 1024;
export const mailConnectionTimeoutMs: number = 30_000;

// Draft composition and SMTP submission both need a complete MIME message.
export const mailDraftByteLimit: number = 5 * 1024 * 1024;

export const maxMailBatchSize = 100;
export const maxImapUid = 4_294_967_295;

export type MailService = "generic_imap" | "netease_mail" | "netease_enterprise_mail" | "qq_mail";
