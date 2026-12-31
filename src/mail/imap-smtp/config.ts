export const mailImapPort: number = 993;
export const mailSmtpPort: number = 465;
export const mailMessageFetchByteLimit: number = 5 * 1024 * 1024;
export const mailAttachmentDownloadByteLimit: number = 25 * 1024 * 1024;
export const mailConnectionTimeoutMs: number = 30_000;

export const mailActionNames = [
  "send_email",
  "list_folders",
  "search_emails",
  "get_email",
  "download_attachment",
  "mark_email_read",
  "mark_email_unread",
  "move_email",
  "delete_email",
  "get_folder_status",
  "reply_email",
  "forward_email",
] as const;
