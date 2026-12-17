import { googleIdentityScopes } from "../googleads/scopes.ts";

const presentationsReadonlyScope = "https://www.googleapis.com/auth/presentations.readonly";
const presentationsScope = "https://www.googleapis.com/auth/presentations";
const googleDriveReadonlyScope = "https://www.googleapis.com/auth/drive.readonly";
const googleDriveFullScope = "https://www.googleapis.com/auth/drive";

export const googleSlidesReadScopes: string[] = [presentationsReadonlyScope, googleDriveReadonlyScope];
export const googleSlidesWriteScopes: string[] = [presentationsScope, googleDriveFullScope];
export const googleSlidesOAuthScopes: string[] = [
  presentationsReadonlyScope,
  presentationsScope,
  googleDriveReadonlyScope,
  googleDriveFullScope,
  ...googleIdentityScopes,
];
