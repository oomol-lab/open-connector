import { googleIdentityScopes } from "../googleads/scopes.ts";

const googleSheetsReadonlyScope = "https://www.googleapis.com/auth/spreadsheets.readonly";
const googleSheetsFullScope = "https://www.googleapis.com/auth/spreadsheets";
const googleDriveReadonlyScope = "https://www.googleapis.com/auth/drive.readonly";
const googleDriveFullScope = "https://www.googleapis.com/auth/drive";

export const googlesheetsReadScopes: string[] = [googleSheetsReadonlyScope, googleDriveReadonlyScope];
export const googlesheetsWriteScopes: string[] = [googleSheetsFullScope, googleDriveFullScope];
export const googlesheetsOAuthScopes: string[] = [
  googleSheetsReadonlyScope,
  googleSheetsFullScope,
  googleDriveReadonlyScope,
  googleDriveFullScope,
  ...googleIdentityScopes,
];
