const jiraReadWorkScope = "read:jira-work";
const jiraReadUserScope = "read:jira-user";
const jiraWriteWorkScope = "write:jira-work";
const jiraOfflineAccessScope = "offline_access";

export const jiraReadScopes: string[] = [jiraReadWorkScope, jiraReadUserScope];
export const jiraWriteScopes: string[] = [jiraWriteWorkScope];
export const jiraOAuthScopes: string[] = [
  "manage:jira-webhook",
  jiraReadWorkScope,
  jiraReadUserScope,
  jiraWriteWorkScope,
  jiraOfflineAccessScope,
];
