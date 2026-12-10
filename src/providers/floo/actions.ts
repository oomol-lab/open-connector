import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "floo";

const appIdField = s.nonEmptyString("The Floo app ID (UUID).");
const deployIdField = s.nonEmptyString("The Floo deploy ID (UUID).");
const pageField = s.positiveInteger("The page number to fetch.");
const perPageField = s.integer("The maximum number of results to return per page.", {
  minimum: 1,
  maximum: 100,
});

const orgSchema = s.looseObject("A Floo organization.", {
  id: s.string("The Floo organization ID."),
  name: s.string("The organization name."),
  slug: s.string("The organization slug."),
});

const appSchema = s.looseObject("A Floo application.", {
  id: s.string("The Floo application ID."),
  name: s.string("The application name."),
  org_id: s.string("The ID of the organization that owns the application."),
  status: s.string("The application status."),
  effective_status: s.nullableString("The effective application status, or null when not reported."),
  deploy_status: s.nullableString("The latest deploy status, or null when the app has not deployed."),
  active_deploy_id: s.nullableString("The ID of the deploy currently serving traffic, or null."),
  last_deploy_id: s.nullableString("The ID of the most recent deploy, or null."),
});

const deploySchema = s.looseObject("A Floo deploy.", {
  id: s.string("The Floo deploy ID."),
  app_id: s.string("The ID of the application the deploy belongs to."),
  status: s.string("The deploy status, such as queued, building, live, or failed."),
  url: s.nullableString("The URL the deploy serves at, or null before it is live."),
  commit_sha: s.nullableString("The commit SHA the deploy was built from, or null."),
  created_at: s.string("When the deploy was created, in ISO 8601 format."),
});

const logEntrySchema = s.looseObject("One Floo runtime log entry.", {
  timestamp: s.string("When the log entry was emitted."),
  severity: s.string("The log severity."),
  message: s.string("The log message."),
  service_name: s.nullableString("The service that emitted the entry, or null."),
  deployment_id: s.nullableString("The deploy that emitted the entry, or null."),
});

const envVarSchema = s.looseObject("A Floo app environment variable.", {
  id: s.string("The environment variable ID."),
  app_id: s.string("The ID of the application the variable belongs to."),
  key: s.string("The environment variable name."),
  masked_value: s.string("The masked variable value."),
  is_secret: s.boolean("Whether the variable is stored as a secret."),
});

const listOrgsOutputSchema = s.object("The Floo organizations the API key can access.", {
  orgs: s.array("Organizations accessible to the authenticated key.", orgSchema),
  total: s.integer("The total number of organizations."),
});

const listAppsInputSchema = s.object(
  "Input for listing Floo applications.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),

    page: pageField,
    per_page: perPageField,
  },
  { optional: ["org_id", "page", "per_page"] },
);

const listAppsOutputSchema = s.object("A paginated list of Floo applications.", {
  apps: s.array("Applications accessible to the authenticated key.", appSchema),
  total: s.integer("The total number of applications."),
  page: s.integer("The current page number."),
  per_page: s.integer("The number of results returned per page."),
});

const getAppInputSchema = s.object(
  "Input for retrieving one Floo application.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),
    app_id: appIdField,
  },
  { required: ["app_id"] },
);

const getAppOutputSchema = s.object("The requested Floo application.", {
  app: appSchema,
});

const listDeploysInputSchema = s.object(
  "Input for listing deploys of one Floo application.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),
    limit: s.integer("Maximum deploys to return.", { minimum: 1, maximum: 100 }),
    cursor: s.string("Opaque deploy pagination cursor."),
    service_id: s.string("Filter by service ID."),
    env: s.string("Filter by environment."),
    commit_sha: s.string("Full lowercase Git commit SHA to filter by."),
    include_build_logs: s.boolean("Include build logs in every deploy row."),

    app_id: appIdField,
    page: pageField,
    per_page: perPageField,
  },
  {
    optional: [
      "org_id",
      "limit",
      "cursor",
      "service_id",
      "env",
      "commit_sha",
      "include_build_logs",
      "page",
      "per_page",
    ],
  },
);

const listDeploysOutputSchema = s.object("A paginated list of Floo deploys for one application.", {
  limit: s.integer("Maximum deploys to return."),
  next_cursor: s.nullableString("Opaque deploy pagination cursor."),
  has_more: s.boolean("Whether more deploys are available."),
  deploys: s.array("Deploys returned for the application.", deploySchema),
  total: s.integer("The total number of deploys."),
  page: s.integer("The current page number."),
  per_page: s.integer("The number of results returned per page."),
});

const createDeployInputSchema = s.object(
  "Input for starting a new Floo deploy of one application.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),
    framework: s.string("Framework to use for this deploy."),
    services: s.array("Services to deploy.", s.string("Service name.")),

    app_id: appIdField,
    branch: s.nonEmptyString("The Git branch to deploy."),
    commit_sha: s.nonEmptyString("The commit SHA to deploy."),
    ref: s.nonEmptyString("The Git ref to deploy."),
    env: s.nonEmptyString("The target environment, such as dev or prod."),
    rebuild: s.boolean("Whether to rebuild without the build cache."),
    skip_migrations: s.boolean("Whether to skip database migrations for this deploy."),
  },
  { optional: ["org_id", "framework", "services", "branch", "commit_sha", "ref", "env", "rebuild", "skip_migrations"] },
);

const deployOutputSchema = s.object("The Floo deploy returned by the API.", {
  deploy: deploySchema,
});

const getLogsInputSchema = s.object(
  "Input for reading runtime logs for one Floo application.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),
    since: s.string("Duration such as 1h or an ISO 8601 timestamp."),
    cron: s.string("Filter by cron job name."),
    deployment: s.string("Deployment ID or latest."),

    app_id: appIdField,
    limit: s.integer("The maximum number of log entries to return.", { minimum: 1, maximum: 500 }),
    severity: s.nonEmptyString("Only return entries with this severity."),
    service: s.nonEmptyString("Only return entries from this service."),
    search: s.nonEmptyString("Only return entries whose message contains this text."),
    env: s.nonEmptyString("The environment to read logs from, such as dev or prod."),
    cursor: s.nonEmptyString("Cursor returned by the previous response to continue listing entries."),
  },
  { optional: ["org_id", "since", "cron", "deployment", "limit", "severity", "service", "search", "env", "cursor"] },
);

const getLogsOutputSchema = s.object("Runtime log entries for one Floo application.", {
  logs: s.array("Log entries returned for the application.", logEntrySchema),
  total: s.integer("The total number of matching log entries."),
  app_name: s.string("The name of the application the logs belong to."),
  limit: s.integer("The maximum number of entries returned."),
  next_cursor: s.nullableString("Cursor for the next page, or null when there are no more entries."),
  has_more: s.boolean("Whether more log entries are available."),
});

const setEnvVarInputSchema = s.object(
  "Input for setting one environment variable or secret on a Floo application.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),
    env: s.string("Target environment; defaults to dev."),
    preview: s.string("Preview environment selector."),
    service_id: s.nullableString("Service ID, or null for app-level configuration."),
    allowed_hosts: s.array(
      "Hosts allowed to receive this secret through the sandbox credentials broker; an empty list clears the restriction list.",
      s.string("Allowed hostname or wildcard."),
      { maxItems: 20 },
    ),

    app_id: appIdField,
    key: s.nonEmptyString("The environment variable name."),
    value: s.string("The environment variable value."),
    is_secret: s.boolean("Whether to store the value as a secret."),
  },
  {
    required: ["app_id", "key", "value"],
    optional: ["org_id", "env", "preview", "service_id", "allowed_hosts", "is_secret"],
  },
);

const setEnvVarOutputSchema = s.object("The Floo environment variable that was set.", {
  env_var: envVarSchema,
});

const rollbackAppInputSchema = s.object(
  "Input for rolling a Floo application back to a previous deploy.",
  {
    org_id: s.string("Organization ID to select; omitted uses the key default."),

    app_id: appIdField,
    deploy_id: deployIdField,
  },
  { required: ["app_id", "deploy_id"] },
);

export const flooActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_orgs",
    operationType: "read",
    description: "List the Floo organizations the API key can access.",
    inputSchema: s.object("No input is required to list Floo organizations.", {}),
    outputSchema: listOrgsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_apps",
    operationType: "read",
    description: "List Floo applications accessible to the API key.",
    inputSchema: listAppsInputSchema,
    outputSchema: listAppsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_app",
    operationType: "read",
    description: "Retrieve one Floo application by ID.",
    inputSchema: getAppInputSchema,
    outputSchema: getAppOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_deploys",
    operationType: "read",
    description: "List deploys for one Floo application.",
    inputSchema: listDeploysInputSchema,
    outputSchema: listDeploysOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_deploy",
    operationType: "write",
    description: "Start a new deploy of a Floo application.",
    inputSchema: createDeployInputSchema,
    outputSchema: deployOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_logs",
    operationType: "read",
    description: "Read runtime logs for one Floo application.",
    inputSchema: getLogsInputSchema,
    outputSchema: getLogsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "set_env_var",
    operationType: "write",
    description: "Set an environment variable or secret on a Floo application.",
    inputSchema: setEnvVarInputSchema,
    outputSchema: setEnvVarOutputSchema,
  }),
  defineProviderAction(service, {
    name: "rollback_app",
    operationType: "destructive",
    description: "Roll a Floo application back to a previous deploy.",
    inputSchema: rollbackAppInputSchema,
    outputSchema: deployOutputSchema,
  }),
];
