import type { JsonSchema } from "../../core/types.ts";
import type { AxiomOperation } from "./operation.ts";

import { s } from "../../core/json-schema.ts";
import { returns, returnsDeleted, returnsList } from "./operation.ts";

const allowed = (operations: readonly string[], description?: string): JsonSchema =>
  s.array(s.stringEnum(operations), { description });
const allOperations = ["create", "read", "update", "delete"];

const datasetOperations = {
  ingest: allowed(["create"], "Add events."),
  query: allowed(["read"], "Run queries."),
  share: allowed(["create", "read", "delete"], "Share the dataset with others."),
  starredQueries: allowed(allOperations, "Saved queries."),
  trim: allowed(["update"], "Delete old data."),
  vacuum: allowed(["update"], "Delete fields from the schema."),
  virtualFields: allowed(allOperations, "Fields that Axiom computes in a query."),
};

const organizationOperations = {
  annotations: allowed(allOperations),
  apiTokens: allowed(allOperations),
  auditLog: allowed(["read"]),
  billing: allowed(["read", "update"], "Plan and billing settings."),
  dashboards: allowed(allOperations),
  datasets: allowed(allOperations, "Datasets and their fields. Access to the events is in datasetCapabilities."),
  endpoints: allowed(allOperations),
  integrations: allowed(allOperations, "Apps that are connected to Axiom."),
  labels: allowed(allOperations),
  monitors: allowed(allOperations),
  notifiers: allowed(allOperations),
  rbac: allowed(allOperations, "Roles and groups."),
  sharedAccessKeys: allowed(["read", "update"]),
  users: allowed(allOperations, "Members of the organization and their roles."),
  views: allowed(allOperations, "Views themselves. Access to their data is in viewCapabilities."),
};

const viewOperations = {
  query: allowed(["read"], "Run queries."),
  share: allowed(["create", "read", "delete"], "Share the view with others."),
};

const capabilities = (object: (properties: Record<string, JsonSchema>) => JsonSchema): Record<string, JsonSchema> => ({
  datasetCapabilities: s.record(
    'What is allowed in each dataset, by dataset name, such as {"logs": {"query": ["read"]}}.',
    object(datasetOperations),
  ),
  orgCapabilities: s.describe(
    object(organizationOperations),
    'What is allowed in the whole organization, by kind of resource, such as {"monitors": ["read"]}.',
  ),
  viewCapabilities: s.record(
    'What is allowed in each view, by view name, such as {"errors": {"query": ["read"]}}.',
    object(viewOperations),
  ),
});
const capabilityInputs = capabilities((properties) => s.object(properties));
const capabilityFields = capabilities((properties) => s.looseObject(properties));

const tokenId = s.nonEmptyString("API token ID, as list_api_tokens returns it.");
const tokenSettings = {
  name: s.nonEmptyString("Token name."),
  description: s.string("Token description."),
  expiresAt: s.nullable(
    s.dateTime(
      "Time in RFC 3339 when the token stops working, such as 2027-01-01T00:00:00Z. Without it, the token does not expire.",
    ),
  ),
  ...capabilityInputs,
};

const apiTokenFields = {
  id: s.string("API token ID."),
  name: s.string("Token name."),
  description: s.string("Token description."),
  expiresAt: s.nullable(s.dateTime("Time when the token stops working.")),
  apiLastUsed: s.nullable(s.dateTime("Time of the last request that did not add events.")),
  ingestLastUsed: s.nullable(s.dateTime("Time of the last request that added events.")),
  auditIdentity: s.string("Identity of the token in the audit log."),
  samlAuthenticated: s.boolean("Whether the token has a SAML sign-in."),
  ...capabilityFields,
};
const apiToken = s.looseObject("An API token without its secret.", apiTokenFields);
const apiTokenWithSecret = s.looseObject("The new API token with its secret.", {
  ...apiTokenFields,
  token: s.string("Secret of the token, which programs send to Axiom. Axiom shows it only in this answer."),
});

const userId = s.nonEmptyString("User ID, as list_users returns it.");
const userRole = s.nonEmptyString(
  "Role of the user: the ID of a custom role, as list_roles returns it, or one of the built-in roles owner, admin, user, read-only, and none. The names of the built-in roles have the prefix axiom- only in groups. The role.id in list_users shows the roles that members have now.",
);
const user = s.looseObject("A user.", {
  id: s.string("User ID."),
  name: s.string("Full name."),
  email: s.string("Email address."),
  role: s.looseObject("Role of the user in the organization, without the roles that come from groups.", {
    id: s.string("Role ID."),
    name: s.string("Role name."),
  }),
});

const organizationId = s.nonEmptyString("Organization ID, as list_organizations returns it, such as my-org-a1b2.");
const organizationName = s.nonEmptyString("Organization name.");
const organization = s.looseObject("An organization.", {
  id: s.string("Organization ID."),
  name: s.string("Organization name."),
  role: s.string("Role of the user in the organization."),
  primaryEmail: s.string("Main email address of the organization."),
  defaultEdgeDeployment: s.string("Edge deployment that stores the data of a new dataset."),
  plan: s.string("Plan, such as personal, axiomCloud, or enterprise."),
  planCreated: s.string("Time when the plan started."),
  paymentStatus: s.string("State of the payments: na, success, failed, or blocked."),
  firstFailedPayment: s.string("Time of the first failed payment."),
  lastUsageSync: s.string("Time when Axiom last updated the usage."),
  license: s.looseObject("What the plan includes, and its limits.", {
    id: s.string("License ID."),
    tier: s.string("Plan of the license."),
    issuer: s.string("Who issued the license."),
    issuedTo: s.string("Who the license is for."),
    issuedAt: s.dateTime("Time when the license was issued."),
    validFrom: s.dateTime("Time when the license starts."),
    expiresAt: s.nullable(s.dateTime("Time when the license ends.")),
    billingPeriodStart: s.dateTime("Start of the billing period."),
    billingPeriodEnd: s.dateTime("End of the billing period."),
    monthlyIngestGb: s.integer("Data that can be added in a month, in GB."),
    monthlyQueryGbHours: s.integer("Query compute in a month, in GB-hours."),
    storageAllowanceGB: s.integer("Storage in GB."),
    apiRateLimitPerSecond: s.integer("API requests in a second."),
    maxUsers: s.integer("Number of users."),
    maxDatasets: s.integer("Number of datasets."),
    maxFields: s.integer("Number of fields in a dataset."),
    maxMonitors: s.integer("Number of monitors."),
    maxEndpoints: s.integer("Number of endpoints."),
    maxQueryWindowSeconds: s.integer("Longest time range of a query, in seconds."),
    maxAuditWindowSeconds: s.integer("Longest time range of the audit log, in seconds."),
    withAuths: s.array("Sign-in methods.", s.string()),
    features: s.record("Whether each feature is on, by feature name.", s.boolean()),
    defaultEdgeDeployment: s.string("Edge deployment that is the default."),
    edgeDeployments: s.array("Edge deployments that the organization can use.", s.string()),
  }),
  metaCreated: s.string("Time when the organization was created."),
  metaModified: s.string("Time when the organization was last changed."),
  metaVersion: s.string("Version of the organization record."),
});

const roleId = s.nonEmptyString("ID of a custom role, as list_roles returns it.");
const roleInputs = {
  name: s.nonEmptyString("Role name. It must be unique and must not start with axiom-."),
  description: s.string("Role description."),
  ...capabilityInputs,
};
const role = s.looseObject("A custom role.", {
  id: s.string("Role ID."),
  name: s.string("Role name."),
  description: s.string("Role description."),
  members: s.array("IDs of the users who have the role directly, not through a group.", s.string()),
  ...capabilityFields,
});

const groupId = s.nonEmptyString("Group ID, as list_groups returns it.");
const groupInputs = {
  name: s.nonEmptyString("Group name. It must be unique."),
  description: s.string("Group description."),
  members: s.stringArray("IDs of the users in the group, as list_users returns them."),
  roles: s.stringArray(
    "IDs of the roles that every member gets: custom roles, as list_roles returns them, or the built-in roles axiom-owner, axiom-admin, axiom-user, axiom-read-only, and axiom-none.",
  ),
};
const group = s.looseObject("A group.", {
  id: s.string("Group ID."),
  name: s.string("Group name."),
  description: s.string("Group description."),
  members: s.array("IDs of the users in the group.", s.string()),
  roles: s.array("IDs of the roles that every member gets.", s.string()),
  isManaged: s.boolean(
    "Whether the group comes from an identity provider. Axiom does not delete such a group or change its members.",
  ),
});

export const accessOperations: readonly AxiomOperation[] = [
  {
    name: "list_api_tokens",
    operationType: "read",
    description:
      "List the active API tokens of the organization with their capabilities and the time of their last use. Secrets, expired tokens, and personal access tokens are not in the list.",
    capability: "apiTokens|read",
    path: "/v2/tokens",
    inputSchema: s.actionInput({}),
    ...returnsList("apiTokens", "The active API tokens.", apiToken),
  },
  {
    name: "get_api_token",
    operationType: "read",
    description:
      "Get an active API token with its capabilities and the time of its last use. The secret is not in the answer.",
    capability: "apiTokens|read",
    path: "/v2/tokens/{token_id}",
    inputSchema: s.actionInput({ token_id: tokenId }, ["token_id"]),
    ...returns("apiToken", apiToken),
  },
  {
    name: "create_api_token",
    operationType: "write",
    description:
      "Create an API token and get its secret in the field token. Axiom shows the secret only in this answer, so store it in a safe place at once. The secret also becomes part of this conversation. To avoid that, a user can create the token in Axiom under Settings > API tokens. Grant at least one capability, and only capabilities that this connection has itself. The capabilities of a token cannot be changed later.",
    capability: "apiTokens|create",
    method: "POST",
    path: "/v2/tokens",
    inputSchema: s.actionInput(tokenSettings, ["name"]),
    ...returns("apiToken", apiTokenWithSecret),
  },
  {
    name: "regenerate_api_token",
    operationType: "destructive",
    description:
      "Replace an API token with a new one that has the same capabilities, and get the new secret in the field token. Axiom shows the secret only in this answer, so store it in a safe place at once. The secret also becomes part of this conversation. Every program that uses the old secret loses access at existingTokenExpiresAt. This includes this connection when it uses that token. A token that has an expiration date cannot be regenerated, so use create_api_token for it.",
    capability: "apiTokens|update",
    method: "POST",
    path: "/v2/tokens/{token_id}/regenerate",
    inputSchema: s.actionInput(
      {
        token_id: tokenId,
        existingTokenExpiresAt: s.dateTime(
          "Time in RFC 3339 when the old secret stops working. Use the current time to end it at once, or a later time to keep both secrets working until programs have the new one.",
        ),
        newTokenExpiresAt: s.nullable(
          s.dateTime(
            "Time in RFC 3339 when the new token stops working. Axiom refuses the request when newToken.expiresAt is set too.",
          ),
        ),
        newToken: s.actionInput(
          tokenSettings,
          ["name"],
          "Settings of the new token. Leave it out to keep the capabilities of the old token.",
        ),
      },
      ["token_id", "existingTokenExpiresAt"],
    ),
    ...returns("apiToken", apiTokenWithSecret),
  },
  {
    name: "delete_api_token",
    operationType: "destructive",
    description:
      "Delete an API token for good. Every program that uses the token loses access. This includes this connection when it uses that token.",
    capability: "apiTokens|delete",
    method: "DELETE",
    path: "/v2/tokens/{token_id}",
    inputSchema: s.actionInput({ token_id: tokenId }, ["token_id"]),
    ...returnsDeleted,
  },

  {
    name: "get_current_user",
    operationType: "read",
    description:
      "Get the user who owns the token of this connection, with the role in the organization. Needs a connection with a personal access token.",
    path: "/v2/user",
    inputSchema: s.actionInput({}),
    ...returns("user", user),
  },
  {
    name: "update_current_user",
    operationType: "write",
    description:
      "Change the name of the user who owns the token of this connection. The answer does not contain the role. Needs a connection with a personal access token.",
    method: "PUT",
    path: "/v2/user",
    inputSchema: s.actionInput({ name: s.nonEmptyString("New full name.") }, ["name"]),
    ...returns("user", user),
  },

  {
    name: "list_users",
    operationType: "read",
    description: "List the members of the organization with their roles.",
    capability: "users|read",
    path: "/v2/users",
    inputSchema: s.actionInput({}),
    ...returnsList("users", "The members.", user),
  },
  {
    name: "get_user",
    operationType: "read",
    description: "Get one member of the organization with the role.",
    capability: "users|read",
    path: "/v2/users/{user_id}",
    inputSchema: s.actionInput({ user_id: userId }, ["user_id"]),
    ...returns("user", user),
  },
  {
    name: "create_user",
    operationType: "write",
    description:
      "Add a user to the organization. Axiom sends an invitation to the email address. Axiom refuses an address that is already a member, and a user above the limit of the plan. To give the role owner, the connection needs the personal access token of an owner.",
    capability: "users|create",
    method: "POST",
    path: "/v2/users",
    inputSchema: s.actionInput(
      {
        name: s.nonEmptyString("Full name. It has no effect when the email address already has an Axiom account."),
        email: s.email("Email address, which gets the invitation."),
        role: userRole,
      },
      ["name", "email", "role"],
    ),
    ...returns("user", user),
  },
  {
    name: "update_user_role",
    operationType: "write",
    description:
      "Change the role of a member of the organization. Nobody can change their own role. To give or take away the role owner, the connection needs the personal access token of an owner.",
    capability: "users|update",
    method: "PUT",
    path: "/v2/users/{user_id}/role",
    inputSchema: s.actionInput({ user_id: userId, role: userRole }, ["user_id", "role"]),
    ...returns("user", user),
  },
  {
    name: "delete_user",
    operationType: "destructive",
    description:
      "Remove a user from the organization. The Axiom account of the user stays. API tokens that the user created can keep working, so delete them with delete_api_token when they must stop. Axiom refuses to remove the last member. A personal access token can remove an owner only when it belongs to an owner too.",
    capability: "users|delete",
    method: "DELETE",
    path: "/v2/users/{user_id}",
    inputSchema: s.actionInput({ user_id: userId }, ["user_id"]),
    ...returnsDeleted,
  },

  {
    name: "list_organizations",
    operationType: "read",
    description:
      "List the organizations of the user who owns the token, with their plans and limits. An organization that requires SAML sign-in is only in the list when the token has a SAML sign-in. Needs a connection with a personal access token.",
    path: "/v2/orgs",
    inputSchema: s.actionInput({}),
    ...returnsList("organizations", "The organizations.", organization),
  },
  {
    name: "get_organization",
    operationType: "read",
    description:
      "Get an organization with its plan and limits. The user who owns the token must be a member. Needs a connection with a personal access token.",
    path: "/v2/orgs/{organization_id}",
    inputSchema: s.actionInput({ organization_id: organizationId }, ["organization_id"]),
    ...returns("organization", organization),
  },
  {
    name: "create_organization",
    operationType: "write",
    description:
      "Create an organization on the Personal plan. The user who owns the token becomes its owner. Axiom limits how many organizations a user can have. The other actions keep working in the organization of this connection, not in the new one. Needs a connection with a personal access token.",
    method: "POST",
    path: "/v2/orgs",
    inputSchema: s.actionInput(
      {
        name: organizationName,
        edgeDeployment: s.nonEmptyString(
          "Edge deployment that stores the data of the organization, such as cloud.us-east-1.aws. It cannot be changed later.",
        ),
      },
      ["name"],
    ),
    ...returns("organization", organization),
  },
  {
    name: "update_organization",
    operationType: "write",
    description:
      "Rename an organization. The user who owns the token must be an owner of the organization. Needs a connection with a personal access token.",
    method: "PUT",
    path: "/v2/orgs/{organization_id}",
    inputSchema: s.actionInput({ organization_id: organizationId, name: organizationName }, [
      "organization_id",
      "name",
    ]),
    ...returns("organization", organization),
  },

  {
    name: "list_roles",
    operationType: "read",
    description:
      "List the custom roles of the organization with their capabilities and members. The built-in roles axiom-owner, axiom-admin, axiom-user, axiom-read-only, and axiom-none are not in the list.",
    capability: "rbac|read",
    path: "/v2/rbac/roles",
    inputSchema: s.actionInput({}),
    ...returnsList("roles", "The custom roles.", role),
  },
  {
    name: "get_role",
    operationType: "read",
    description:
      "Get a custom role with its capabilities and members. Axiom answers 404 for a built-in role such as axiom-admin.",
    capability: "rbac|read",
    path: "/v2/rbac/roles/{role_id}",
    inputSchema: s.actionInput({ role_id: roleId }, ["role_id"]),
    ...returns("role", role),
  },
  {
    name: "create_role",
    operationType: "write",
    description:
      "Create a custom role, which is a set of capabilities. Give it to a user with update_user_role, or to a group with create_group or update_group. Needs an Enterprise plan or the RBAC add-on.",
    capability: "rbac|create",
    method: "POST",
    path: "/v2/rbac/roles",
    inputSchema: s.actionInput(roleInputs, ["name"]),
    ...returns("role", role),
  },
  {
    name: "update_role",
    operationType: "destructive",
    description:
      "Replace the name, the description, and the capabilities of a custom role. A setting that you leave out is cleared, so read the role with get_role first. The members stay. Needs an Enterprise plan or the RBAC add-on.",
    capability: "rbac|create",
    method: "PUT",
    path: "/v2/rbac/roles/{role_id}",
    inputSchema: s.actionInput({ role_id: roleId, ...roleInputs }, ["role_id", "name"]),
    ...returns("role", role),
  },
  {
    name: "delete_role",
    operationType: "destructive",
    description:
      "Delete a custom role for good. Users who have the role directly get the built-in role none, which allows nothing. Groups lose the role. Needs an Enterprise plan or the RBAC add-on.",
    capability: "rbac|create",
    method: "DELETE",
    path: "/v2/rbac/roles/{role_id}",
    inputSchema: s.actionInput({ role_id: roleId }, ["role_id"]),
    ...returnsDeleted,
  },

  {
    name: "list_groups",
    operationType: "read",
    description: "List the groups of the organization with their roles and members.",
    capability: "rbac|read",
    path: "/v2/rbac/groups",
    inputSchema: s.actionInput({}),
    ...returnsList("groups", "The groups.", group),
  },
  {
    name: "get_group",
    operationType: "read",
    description: "Get a group with its roles and members.",
    capability: "rbac|read",
    path: "/v2/rbac/groups/{group_id}",
    inputSchema: s.actionInput({ group_id: groupId }, ["group_id"]),
    ...returns("group", group),
  },
  {
    name: "create_group",
    operationType: "write",
    description:
      "Create a group. Its members get the roles of the group in addition to their own role. All roles must exist, and nobody can add themselves as a member. Needs an Enterprise plan or the RBAC add-on.",
    capability: "rbac|create",
    method: "POST",
    path: "/v2/rbac/groups",
    inputSchema: s.actionInput(groupInputs, ["name"]),
    ...returns("group", group),
  },
  {
    name: "update_group",
    operationType: "destructive",
    description:
      "Replace the name, the description, the members, and the roles of a group. A setting that you leave out is cleared, so read the group with get_group first. The members stay the same when isManaged is true. Needs an Enterprise plan or the RBAC add-on.",
    capability: "rbac|create",
    method: "PUT",
    path: "/v2/rbac/groups/{group_id}",
    inputSchema: s.actionInput({ group_id: groupId, ...groupInputs }, ["group_id", "name"]),
    ...returns("group", group),
  },
  {
    name: "delete_group",
    operationType: "destructive",
    description:
      "Delete a group for good. Its members lose the roles that the group gave them, and everyone in the organization gets access to the dashboards that the group owned. Axiom refuses to delete a group that has isManaged set to true. Needs an Enterprise plan or the RBAC add-on.",
    capability: "rbac|create",
    method: "DELETE",
    path: "/v2/rbac/groups/{group_id}",
    inputSchema: s.actionInput({ group_id: groupId }, ["group_id"]),
    ...returnsDeleted,
  },
];
