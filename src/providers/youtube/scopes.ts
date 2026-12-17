import { googleIdentityScopes } from "../googleads/scopes.ts";

const youtubeReadScope = "https://www.googleapis.com/auth/youtube.readonly";
const youtubeWriteScope = "https://www.googleapis.com/auth/youtube.force-ssl";

export const youtubeReadScopes: string[] = [youtubeReadScope];
export const youtubeWriteScopes: string[] = [youtubeWriteScope];
export const youtubeProviderScopes: string[] = [youtubeReadScope, youtubeWriteScope, ...googleIdentityScopes];
