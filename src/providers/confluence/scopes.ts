export const confluenceSearchScope = "search:confluence";
export const confluenceSpaceReadScope = "read:space:confluence";
export const confluencePageReadScope = "read:page:confluence";
export const confluencePageWriteScope = "write:page:confluence";
const confluenceOfflineAccessScope = "offline_access";

export const confluenceOAuthScopes: string[] = [
  confluenceSearchScope,
  confluenceSpaceReadScope,
  confluencePageReadScope,
  confluencePageWriteScope,
  confluenceOfflineAccessScope,
];
