interface CreateSourceInput {
  readonly version: 1;
  readonly name: string;
  readonly connectionId: string;
  readonly teamId: string | null;
  readonly eventTypes: string[];
}

export interface CreateFeishuEventSource extends CreateSourceInput {
  readonly kind?: "feishu";
  readonly verificationToken: string;
  readonly encryptKey: string;
  readonly manageSubscriptions: boolean;
}

export interface CreateSlackEventSource extends CreateSourceInput {
  readonly kind: "slack";
  readonly appId: string;
  readonly workspaceId: string;
  readonly signingSecret: string;
}

export interface CreateIntercomEventSource extends CreateSourceInput {
  readonly kind: "intercom";
  readonly appId: string;
  readonly signingSecret: string;
}

export interface CreateSentryEventSource extends CreateSourceInput {
  readonly kind: "sentry";
  readonly appId: string;
  readonly installationId: string;
  readonly organizationId: string;
  readonly signingSecret: string;
}

export interface CreateZoomEventSource extends CreateSourceInput {
  readonly kind: "zoom";
  readonly appId: string;
  readonly signingSecret: string;
}

export interface CreateFirefliesEventSource extends CreateSourceInput {
  readonly kind: "fireflies";
  readonly signingSecret: string;
}

export interface CreateJiraEventSource extends CreateSourceInput {
  readonly kind: "jira";
  readonly project: string;
}

export interface CreateMicrosoftTeamsEventSource extends CreateSourceInput {
  readonly kind: "microsoft_teams";
  /** Microsoft Entra tenant whose activities this Source accepts; every tenant when omitted. */
  readonly tenantId?: string;
}

export type CreateEventSource =
  | CreateFeishuEventSource
  | CreateSlackEventSource
  | CreateIntercomEventSource
  | CreateSentryEventSource
  | CreateZoomEventSource
  | CreateFirefliesEventSource
  | CreateJiraEventSource
  | CreateMicrosoftTeamsEventSource;

export interface UpdateEventSource {
  readonly signingSecret?: string;
  readonly version: 1;
  readonly expectedRevision: number;
  readonly name: string;
  readonly enabled: boolean;
  readonly eventTypes: string[];
  readonly verificationToken?: string;
  readonly encryptKey?: string;
}

export interface EventSourceView {
  readonly appId: string;
  readonly workspaceId?: string;
  readonly tenantId?: string | null;
  readonly installationId?: string;
  readonly organizationId?: string;
  readonly projectId?: string;
  readonly projectKey?: string;
  readonly subscriptionStatus?: "idle" | "pending" | "ready" | "error";
  readonly lastError?: string;
  readonly signingSecretConfigured?: boolean;
  readonly manageSubscriptions: boolean;
  readonly verificationTokenConfigured: boolean;
  readonly encryptKeyConfigured: boolean;
  readonly verifiedAt: string | null;
}

export interface EventSource extends EventSourceView {
  readonly version: 1;
  readonly sourceId: string;
  readonly revision: number;
  readonly name: string;
  readonly provider:
    | "feishu"
    | "feishu_app_bot"
    | "slackbot"
    | "intercom"
    | "sentry"
    | "zoom"
    | "fireflies"
    | "jira"
    | "microsoft_teams_bot";
  readonly connectionId: string;
  readonly teamId: string | null;
  readonly enabled: boolean;
  readonly eventTypes: string[];
  readonly endpointUrl: string | null;
  readonly lastReceivedAt: string | null;
  readonly updatedAt: string;
  readonly consumers: { flowId: string; flowName: string; triggerNodeId: string }[];
}
