import { googleIdentityScopes } from "../googleads/scopes.ts";

const googleDocsReadonlyScope = "https://www.googleapis.com/auth/documents.readonly";
const googleDocsWriteScope = "https://www.googleapis.com/auth/documents";
const googleDriveFileScope = "https://www.googleapis.com/auth/drive.file";
const googleSheetsReadonlyScope = "https://www.googleapis.com/auth/spreadsheets.readonly";

export const googledocsReadScopes: string[] = [googleDocsReadonlyScope, googleDriveFileScope];
export const googledocsWriteScopes: string[] = [googleDocsWriteScope, googleDriveFileScope];
export const googledocsSheetsReadScopes: string[] = [googleSheetsReadonlyScope, googleDriveFileScope];
export const googledocsOAuthScopes: string[] = [
  googleDocsReadonlyScope,
  googleDocsWriteScope,
  googleDriveFileScope,
  googleSheetsReadonlyScope,
  ...googleIdentityScopes,
];
