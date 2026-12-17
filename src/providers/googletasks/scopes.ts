import { googleIdentityScopes } from "../googleads/scopes.ts";

const googleTasksReadonlyScope = "https://www.googleapis.com/auth/tasks.readonly";
const googleTasksFullScope = "https://www.googleapis.com/auth/tasks";

export const googleTasksReadScopes: string[] = [googleTasksReadonlyScope];
export const googleTasksWriteScopes: string[] = [googleTasksFullScope];
export const googleTasksOAuthScopes: string[] = [
  googleTasksReadonlyScope,
  googleTasksFullScope,
  ...googleIdentityScopes,
];
