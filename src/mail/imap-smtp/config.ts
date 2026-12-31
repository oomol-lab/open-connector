export const mailImapPort: number = 993;
export const mailSmtpPort: number = 465;
export const mailMessageFetchByteLimit: number = 5 * 1024 * 1024;
export const mailAttachmentDownloadByteLimit: number = 25 * 1024 * 1024;
export const mailConnectionTimeoutMs: number = 30_000;

// Draft composition and SMTP submission both need a complete MIME message.
export const mailDraftByteLimit: number = 5 * 1024 * 1024;

export const maxMailBatchSize = 100;
export const maxImapUid = 4_294_967_295;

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
  "batch_get_emails",
  "batch_mark_emails_read",
  "batch_mark_emails_unread",
  "set_email_flag",
  "batch_move_emails",
  "batch_copy_emails",
  "batch_trash_emails",
  "create_folder",
  "rename_folder",
  "delete_folder",
  "save_draft",
  "get_draft",
  "send_draft",
  "delete_draft",
] as const;
