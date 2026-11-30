import type { ProviderActionDefinition } from "../../core/provider-definition.ts";
import type { JsonSchema } from "../../core/types.ts";

import { jsonSchema as s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { displayPointsPerCredit } from "./billing.ts";

function extendObjectSchema(description: string, base: JsonSchema, properties: Record<string, JsonSchema>): JsonSchema {
  const baseProperties = (base.properties ?? {}) as Record<string, JsonSchema>;
  const baseRequired = Array.isArray(base.required) ? (base.required as string[]) : [];
  return {
    ...base,
    description,
    properties: { ...baseProperties, ...properties },
    required: [...baseRequired, ...Object.keys(properties)],
  };
}

const service = "oomol_console";

const teamRoleSchema = s.stringEnum("The role held by the principal in the team.", [
  "creator",
  "admin",
  "member",
  "guest",
]);

const teamSchema = s.object(
  "A team visible to the authenticated OOMOL principal.",
  {
    id: s.nonWhitespaceString("The OOMOL team identifier."),
    name: s.string("The team display name."),
    avatar: s.string("The team avatar URL."),
    creatorUserId: s.string("The user identifier of the team creator."),
    status: s.stringEnum("The current team status.", ["normal", "paused"]),
    role: teamRoleSchema,
    writable: s.boolean("Whether the authenticated principal can modify the team."),
    systemCreated: s.boolean("Whether OOMOL created the team as the account's default team."),
  },
  {
    optional: ["avatar", "creatorUserId", "status", "role", "writable", "systemCreated"],
  },
);

const teamMemberSchema = s.object(
  "A member of the current OOMOL team.",
  {
    userId: s.nonWhitespaceString("The OOMOL user or service-account identifier."),
    userType: s.stringEnum("The type of team member.", ["user", "service_account"]),
    name: s.string("The member display name."),
    role: teamRoleSchema,
    disabled: s.boolean("Whether the member is disabled in the team."),
  },
  { optional: ["userType", "name"] },
);

const balanceLotSchema = s.object("One available OOMOL balance lot.", {
  id: s.nonWhitespaceString("The balance lot identifier."),
  sourceType: s.string("The source type that created the balance lot."),
  serviceScope: s.string("The service scope that can consume the balance lot."),
  paymentAmount: s.nullable(s.number("The payment amount associated with the lot.")),
  currency: s.nullable(s.string("The payment currency associated with the lot.")),
  currentCredit: s.string(
    "The remaining raw internal settlement credit as an exact decimal string (1 credit = 200 user-facing points; use currentPoints for user-facing display).",
  ),
  currentPoints: s.string(
    "The remaining user-facing balance in display points as an exact decimal string (currentCredit * 200). Present this value directly to users without multiplying again.",
  ),
  originalCredit: s.string(
    "The original raw internal settlement credit as an exact decimal string (1 credit = 200 user-facing points; use originalPoints for user-facing display).",
  ),
  originalPoints: s.string(
    "The original user-facing balance in display points as an exact decimal string (originalCredit * 200). Present this value directly to users without multiplying again.",
  ),
  available: s.boolean("Whether the balance lot is currently available."),
  orderNumber: s.nullable(s.string("The billing order number associated with the lot.")),
  promoCode: s.nullable(s.string("The promotional code associated with the lot.")),
  expiresAt: s.nullable(s.number("The expiration timestamp in milliseconds.")),
  createdAt: s.number("The creation timestamp in milliseconds."),
});

const statsMeteringPointSchema = s.object(
  "One daily OOMOL usage data point.",
  {
    time: s.number("The start timestamp of the data point in milliseconds."),
    source: s.string("The metering source represented by the data point."),
    subject: s.string("The metering subject represented by the data point."),
    totalUsage: s.string("The total usage reported for the data point."),
    eventCount: s.nonNegativeInteger("The number of metering events in the data point."),
  },
  { optional: ["source", "subject", "totalUsage"] },
);

const meteringSubjectTotalSchema = s.object("The usage total for one metering subject.", {
  totalUsage: s.string("The total usage reported for the subject."),
  eventCount: s.nonNegativeInteger("The number of metering events reported for the subject."),
});

const statsRangeSchema = s.object("The effective time range used by OOMOL Insight.", {
  startTime: s.number("The inclusive range start timestamp in milliseconds."),
  endTime: s.number("The exclusive range end timestamp in milliseconds."),
});

const executionLogItemSchema = s.object(
  "One action execution record for the requested Connection.",
  {
    executionId: s.nonWhitespaceString("The execution identifier."),
    service: s.nonWhitespaceString("The provider service identifier."),
    action: s.nonWhitespaceString("The executed action name."),
    actor: s.string("The actor that triggered the execution."),
    userId: s.string("The user or service-account identifier that ran the action."),
    status: s.stringEnum("The execution result status.", ["success", "error"]),
    errorCode: s.string("The normalized execution error code."),
    errorMessage: s.string("The execution error message."),
    startedAt: s.string("The execution start timestamp."),
    finishedAt: s.string("The execution finish timestamp."),
    input: s.unknown("The logged action input after configured redaction."),
    outputSummary: s.string("The summarized action output after configured redaction."),
  },
  { optional: ["userId"] },
);

const connectionSchema = s.object("A manageable Connection in the current OOMOL team.", {
  appId: s.nonWhitespaceString("The Connector App ID."),
  service: s.nonWhitespaceString("The provider service identifier."),
  displayName: s.string("The Connection display name."),
  alias: s.nullableString("The optional team-local Connection alias."),
  accountLabel: s.nullableString("The provider account label for the Connection."),
  status: s.nullable(
    s.stringEnum("The current Connection status.", ["active", "reauth_required", "error", "disconnected"]),
  ),
  isDefault: s.boolean("Whether this is the default Connection for its provider."),
});

const selectedActionNamesSchema = {
  ...s.stringArray("The exact provider action names allowed by the permission group.", {
    minItems: 1,
    itemDescription: "A configurable provider action name.",
  }),
  uniqueItems: true,
};

const actionPermissionSchema = s.oneOf(
  [
    s.object("Permission to use every provider action and generic execution surface.", {
      mode: s.literal("all", { description: "Allow every provider action." }),
    }),
    s.object("Permission that denies every provider action.", {
      mode: s.literal("none", { description: "Deny every provider action." }),
    }),
    s.object("Permission to use only an explicit non-empty action allowlist.", {
      mode: s.literal("selected", { description: "Allow only selected provider actions." }),
      actionNames: selectedActionNamesSchema,
    }),
  ],
  { description: "The action permission assigned by a permission group." },
);

const triggerPermissionSchema = s.oneOf(
  [
    s.object(
      "Allow every Trigger of this provider.",
      {
        mode: s.literal("all", { description: "Allow every Trigger." }),
      },
      { optional: [] },
    ),
    s.object(
      "Deny every Trigger of this provider.",
      {
        mode: s.literal("none", { description: "Deny every Trigger." }),
      },
      { optional: [] },
    ),
    s.object(
      "Allow only selected Trigger IDs.",
      {
        mode: s.literal("selected", { description: "Allow selected Triggers." }),
        triggerIds: {
          ...s.stringArray("The full Trigger IDs allowed by this group.", {
            minItems: 1,
            itemDescription: "A Trigger ID returned by the provider trigger-permissions endpoint.",
          }),
          uniqueItems: true,
        },
      },
      { optional: [] },
    ),
  ],
  { description: "The independent Trigger permission for this group." },
);

const defaultPermissionGroupSchema = s.object("The non-deletable default permission group.", {
  kind: s.literal("default", { description: "The permission group kind." }),
  name: s.literal("Default permission group", { description: "The stable default permission group name." }),
  memberScope: s.literal("all", { description: "The members covered by the default permission group." }),
  deletable: s.literal(false, { description: "Whether the default permission group can be deleted." }),
  actionPermission: actionPermissionSchema,
  triggerPermission: s.optional(triggerPermissionSchema),
});

const customPermissionGroupSchema = s.object("A custom Connection permission group.", {
  kind: s.literal("custom", { description: "The permission group kind." }),
  groupId: s.nonWhitespaceString("The stable permission group identifier."),
  name: s.nonWhitespaceString("The permission group display name."),
  memberIds: s.array(
    "The current-team member identifiers assigned to this permission group.",
    s.nonWhitespaceString("An assigned OOMOL team member identifier."),
  ),
  actionPermission: actionPermissionSchema,
  triggerPermission: s.optional(triggerPermissionSchema),
});

const configurableActionSchema = s.object("A provider action that can be considered for permission-group access.", {
  name: s.nonWhitespaceString("The provider action name."),
  description: s.string("The provider action description."),
  operationType: s.stringEnum("The provider action operation type.", ["read", "write", "destructive"]),
  configurable: s.boolean("Whether this action can be selected individually."),
});

const permissionGroupsSnapshotSchema = s.object("The current permission-group configuration for one Connection.", {
  connection: connectionSchema,
  revision: s.nonWhitespaceString("The ETag revision required by subsequent permission-group mutations."),
  defaultGroup: defaultPermissionGroupSchema,
  groups: s.array("The custom permission groups for the Connection.", customPermissionGroupSchema),
  members: s.array("The members of the current OOMOL team.", teamMemberSchema),
  availableActions: s.array(
    "The provider actions available when configuring permission groups.",
    configurableActionSchema,
  ),
});

const permissionMutationBaseInputSchema = {
  appId: s.nonWhitespaceString("The Connector App ID in the current OOMOL team."),
  revision: s.nonWhitespaceString("The exact revision returned by list_connection_permission_groups."),
};

const memberIdsInputSchema = {
  ...s.array(
    "The complete member set that should belong to the permission group after this mutation.",
    s.nonWhitespaceString("An exact current-team member identifier."),
  ),
  uniqueItems: true,
};

const emptyInputSchema = (description: string) => s.object(description, {});

const billingWindowInputSchema = (description: string) =>
  s.object(description, {
    days: s.integer("The number of trailing days to include.", {
      minimum: 1,
      maximum: 90,
      default: 30,
    }),
    utcOffset: s.integer("The UTC offset in whole hours used for daily boundaries.", {
      minimum: -12,
      maximum: 14,
      default: 0,
    }),
  });

const skillPackageSchema = s.object(
  "A published package containing agent skills.",
  {
    packageName: s.nonEmptyString("The exact registry package name, including its scope when present."),
    version: s.string("The latest published package version when available."),
    title: s.string("The package display name when available."),
    description: s.string("The package description."),
    visibility: s.stringEnum("The package visibility when reported by the upstream service.", ["public", "private"]),
    skills: s.array(
      "The skills contained in this package.",
      s.object(
        "One skill published in the package.",
        {
          name: s.nonEmptyString("The skill name or path used for installation."),
          title: s.string("The skill display name when available."),
          description: s.string("The skill description."),
        },
        { optional: ["title"], additionalProperties: true },
      ),
    ),
  },
  { optional: ["version", "title", "visibility"], additionalProperties: true },
);

function createTeamSkillPackageAction<
  const Name extends "add_skill_package_to_team" | "remove_skill_package_from_team",
>(name: Name, operationType: "write" | "destructive", description: string) {
  return defineProviderAction(service, {
    name,
    operationType,
    description,
    requiredScopes: [],
    inputSchema: s.object("The package whose current-team access should change.", {
      packageName: s.nonEmptyString(
        "The exact registry package name, such as @scope/name, without a version or share ID.",
      ),
    }),
    outputSchema: s.object("Confirmation of the package access change for the current team.", {
      success: s.literal(true, { description: "Whether the upstream operation succeeded." }),
      packageName: s.nonEmptyString("The registry package whose team access changed."),
      teamId: s.nonEmptyString("The current OOMOL team identifier."),
    }),
  });
}

export const oomolConsoleActions: readonly ProviderActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_my_skill_packages",
    operationType: "read",
    description:
      "List skill packages maintained by the authenticated identity, including its private packages. A bot's results do not list its owner's packages. Supports keyword search and pagination.",
    requiredScopes: [],
    inputSchema: s.object(
      "Filters for the authenticated identity's published skill packages.",
      {
        query: s.nonEmptyString("Optional keywords to search the identity's maintained skill packages."),
        lang: s.nonEmptyString("The preferred metadata language, such as en or zh-CN."),
        cursor: s.nonEmptyString("The nextCursor returned by the previous page."),
        limit: s.integer("The maximum number of packages to return per page.", {
          minimum: 1,
          maximum: 100,
          default: 30,
        }),
      },
      { optional: ["query", "lang", "cursor"] },
    ),
    outputSchema: s.requiredObject("One page of skill packages maintained by the authenticated identity.", {
      packages: s.array("The identity's maintained skill packages.", skillPackageSchema),
      nextCursor: s.nullableString("The cursor for the next page, or null when there are no more pages."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_team_skill_packages",
    operationType: "read",
    description:
      "List skill packages configured for the current team. Team membership alone does not grant access to an unconfigured private package. This lists team configuration, not local installations.",
    requiredScopes: [],
    inputSchema: s.object(
      "Options for reading the current team's skill packages.",
      {
        lang: s.nonEmptyString("The preferred metadata language, such as en or zh-CN."),
      },
      { optional: ["lang"] },
    ),
    outputSchema: s.requiredObject("The skill packages configured for the current team.", {
      teamId: s.nonEmptyString("The current OOMOL team identifier."),
      packages: s.array("The team's configured skill packages.", skillPackageSchema),
    }),
  }),
  createTeamSkillPackageAction(
    "add_skill_package_to_team",
    "write",
    "Grant the current team access to an entire registry package, including its private skills. Requires package access and team write permission. Does not make the package public or install it locally.",
  ),
  createTeamSkillPackageAction(
    "remove_skill_package_from_team",
    "destructive",
    "Revoke the current team's access through this package binding for the entire registry package. Requires package access and team write permission. Does not delete the package, change its visibility, remove other access grants, or uninstall local skills.",
  ),

  defineProviderAction(service, {
    name: "get_current_scope",
    operationType: "read",
    description: "Return the current OOMOL team scope.",
    requiredScopes: [],
    inputSchema: emptyInputSchema("The input payload for reading the current OOMOL scope."),
    outputSchema: s.object("The current OOMOL execution scope.", {
      scope: s.object("The current team scope.", {
        kind: s.literal("team", { description: "The execution scope kind." }),
        team: teamSchema,
      }),
    }),
  }),
  defineProviderAction(service, {
    name: "list_teams",
    operationType: "read",
    description: "List the OOMOL teams visible to the authenticated account.",
    requiredScopes: [],
    inputSchema: emptyInputSchema("The input payload for listing OOMOL teams."),
    outputSchema: s.object("The teams visible to the authenticated OOMOL account.", {
      teams: s.array("The visible teams, with the system-created team first.", teamSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "get_team_summary",
    operationType: "read",
    description: "Return metadata and member counts for the current OOMOL team.",
    requiredScopes: [],
    inputSchema: emptyInputSchema("The input payload for reading the current team summary."),
    outputSchema: s.object("A summary of the current OOMOL team.", {
      team: teamSchema,
      members: s.object("Derived counts for members of the current team.", {
        total: s.nonNegativeInteger("The total number of team members."),
        active: s.nonNegativeInteger("The number of active team members."),
        disabled: s.nonNegativeInteger("The number of disabled team members."),
        users: s.nonNegativeInteger("The number of user members."),
        serviceAccounts: s.nonNegativeInteger("The number of service-account members."),
      }),
    }),
  }),
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description:
      "Return every available balance lot for the authenticated OOMOL account. User-facing amounts are in *Points fields (1 raw internal credit = 200 points); present *Points directly without multiplying again. *Credit and deficit fields are raw internal settlement credits.",
    requiredScopes: [],
    inputSchema: emptyInputSchema("The input payload for reading the OOMOL account balance."),
    outputSchema: s.object("The complete available balance for the OOMOL account.", {
      scope: s.literal("account", { description: "The billing scope represented by this result." }),
      displayPointsPerCredit: s.literal(displayPointsPerCredit, {
        description:
          "The fixed conversion factor from raw internal credits to user-facing display points (200 points per credit).",
      }),
      items: s.array("All available balance lots across every upstream page.", balanceLotSchema),
      nextToken: s.nullable(s.string("The next page token, always null after full aggregation.")),
      total: s.nullable(
        s.object("The aggregate credit totals returned by OOMOL Insight.", {
          originalCredit: s.string(
            "The original aggregate raw internal credit as an exact decimal string (1 credit = 200 user-facing points; use originalPoints for display).",
          ),
          originalPoints: s.string(
            "The original aggregate user-facing balance in display points as an exact decimal string (originalCredit * 200).",
          ),
          currentCredit: s.string(
            "The remaining aggregate raw internal credit as an exact decimal string (1 credit = 200 user-facing points; use currentPoints for display).",
          ),
          currentPoints: s.string(
            "The remaining aggregate user-facing balance in display points as an exact decimal string (currentCredit * 200).",
          ),
        }),
      ),
      deficit: s.nullable(
        s.string(
          "The account deficit in raw internal credits as an exact decimal string (1 credit = 200 user-facing points; use deficitPoints for display).",
        ),
      ),
      deficitPoints: s.nullable(
        s.string("The account deficit in user-facing display points as an exact decimal string (deficit * 200)."),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "get_billing_summary",
    operationType: "read",
    description:
      "Return current-team billing and usage with the authenticated account balance. User-facing amounts are in *Points fields (1 raw internal credit = 200 points); present *Points directly without multiplying again. *Credit and deficit fields are raw internal settlement credits.",
    requiredScopes: [],
    inputSchema: billingWindowInputSchema("The time window used to summarize current-team billing."),
    outputSchema: s.requiredObject("Current-team billing and the authenticated account balance.", {
      teamId: s.nonEmptyString("The current OOMOL team identifier."),
      scope: s.literal("team", { description: "The billing scope represented by this result." }),
      displayPointsPerCredit: s.literal(displayPointsPerCredit, {
        description:
          "The fixed conversion factor from raw internal credits to user-facing display points (200 points per credit).",
      }),
      period: s.requiredObject("The requested billing summary period.", {
        days: s.integer("The number of trailing days included in the summary."),
        startTime: s.number("The period start timestamp in milliseconds."),
        endTime: s.number("The period end timestamp in milliseconds."),
        utcOffset: s.integer("The UTC offset used for daily boundaries."),
      }),
      generalBalanceCredit: s.string(
        "The remaining GENERAL raw internal credit as an exact decimal string (1 credit = 200 user-facing points; use generalBalancePoints for display).",
      ),
      generalBalancePoints: s.string(
        "The remaining GENERAL user-facing balance in display points as an exact decimal string (generalBalanceCredit * 200).",
      ),
      scopedAllowanceCredit: s.string(
        "The remaining non-general visible allowance in raw internal credits as an exact decimal string (1 credit = 200 user-facing points; use scopedAllowancePoints for display).",
      ),
      scopedAllowancePoints: s.string(
        "The remaining non-general visible allowance in user-facing display points as an exact decimal string (scopedAllowanceCredit * 200).",
      ),
      deficit: s.nullable(
        s.string(
          "The account deficit in raw internal credits as an exact decimal string (1 credit = 200 user-facing points; use deficitPoints for display).",
        ),
      ),
      deficitPoints: s.nullable(
        s.string("The account deficit in user-facing display points as an exact decimal string (deficit * 200)."),
      ),
      spentCredit: s.string(
        "The raw internal credit spent during the period as an exact decimal string (1 credit = 200 user-facing points; use spentPoints for display).",
      ),
      spentPoints: s.string(
        "The user-facing display points spent during the period as an exact decimal string (spentCredit * 200).",
      ),
      meteredEvents: s.nonNegativeInteger("The number of metered events during the period."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_usage_breakdown",
    operationType: "read",
    description: "Return the daily current-team usage breakdown by source and subject.",
    requiredScopes: [],
    inputSchema: billingWindowInputSchema("The time window used to read the current-team usage breakdown."),
    outputSchema: s.requiredObject("The OOMOL Insight metering breakdown for the current team.", {
      teamId: s.nonEmptyString("The current OOMOL team identifier."),
      scope: s.literal("team", { description: "The usage scope represented by this result." }),
      effectiveRange: statsRangeSchema,
      dataAsOf: s.number("The timestamp through which metering data is complete."),
      granularity: s.literal("daily", { description: "The time granularity of the returned series." }),
      items: s.array("The daily metering series.", statsMeteringPointSchema),
      total: s.requiredObject("The metering total across all returned sources.", {
        eventCount: s.nonNegativeInteger("The total number of metering events."),
      }),
      sourceTotals: s.record(
        "Metering event totals keyed by source.",
        s.requiredObject("The metering total for one source.", {
          eventCount: s.nonNegativeInteger("The number of metering events for the source."),
        }),
      ),
      subjectTotals: s.record(
        "Metering totals keyed first by source and then by subject.",
        s.record("Metering totals keyed by subject.", meteringSubjectTotalSchema),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_members",
    operationType: "read",
    description: "List members of the current OOMOL team.",
    requiredScopes: [],
    inputSchema: emptyInputSchema("The input payload for listing current-team members."),
    outputSchema: s.object("The members of the current OOMOL team.", {
      members: s.array("The current-team members.", teamMemberSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "list_team_connections",
    operationType: "read",
    description: "List the Connections manageable by an administrator of the current OOMOL team.",
    requiredScopes: [],
    inputSchema: emptyInputSchema("The input payload for listing current-team Connections."),
    outputSchema: s.object("The manageable Connections in the current OOMOL team.", {
      connections: s.array("The manageable current-team Connections.", connectionSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "list_connection_permission_groups",
    operationType: "read",
    description: "List the default and custom permission groups for one current-team Connection.",
    requiredScopes: [],
    inputSchema: s.object("The Connection whose permission groups should be returned.", {
      appId: s.nonWhitespaceString("The Connector App ID in the current OOMOL team."),
    }),
    outputSchema: permissionGroupsSnapshotSchema,
  }),
  defineProviderAction(service, {
    name: "update_connection_default_permission_group",
    operationType: "destructive",
    description: "Replace the action permission of a Connection's non-deletable default permission group.",
    requiredScopes: [],
    inputSchema: s.object("The new default permission-group configuration.", {
      ...permissionMutationBaseInputSchema,
      actionPermission: actionPermissionSchema,
      triggerPermission: s.optional(triggerPermissionSchema),
    }),
    outputSchema: permissionGroupsSnapshotSchema,
  }),
  defineProviderAction(service, {
    name: "create_connection_permission_group",
    operationType: "destructive",
    description: "Create a custom Connection permission group and replace the assignments of its members.",
    requiredScopes: [],
    inputSchema: s.object("The custom permission group to create.", {
      ...permissionMutationBaseInputSchema,
      name: s.nonWhitespaceString("The permission group display name."),
      memberIds: memberIdsInputSchema,
      actionPermission: actionPermissionSchema,
      triggerPermission: s.optional(triggerPermissionSchema),
    }),
    outputSchema: extendObjectSchema(
      "The updated permission groups and the created group identifier.",
      permissionGroupsSnapshotSchema,
      {
        createdGroupId: s.nonWhitespaceString("The created permission group identifier."),
      },
    ),
  }),
  defineProviderAction(service, {
    name: "update_connection_permission_group",
    operationType: "destructive",
    description: "Replace the name, member assignments, and action permission of a custom Connection permission group.",
    requiredScopes: [],
    inputSchema: s.object("The complete replacement for a custom permission group.", {
      ...permissionMutationBaseInputSchema,
      groupId: s.nonWhitespaceString("The permission group identifier to update."),
      name: s.nonWhitespaceString("The new permission group display name."),
      memberIds: memberIdsInputSchema,
      actionPermission: actionPermissionSchema,
      triggerPermission: s.optional(triggerPermissionSchema),
    }),
    outputSchema: extendObjectSchema(
      "The updated permission groups and canonical updated group identifier.",
      permissionGroupsSnapshotSchema,
      {
        updatedGroupId: s.nonWhitespaceString("The canonical permission group identifier after any legacy migration."),
      },
    ),
  }),
  defineProviderAction(service, {
    name: "delete_connection_permission_group",
    operationType: "destructive",
    description: "Delete a custom Connection permission group so its members return to the default group.",
    requiredScopes: [],
    inputSchema: s.object("The custom permission group to delete.", {
      ...permissionMutationBaseInputSchema,
      groupId: s.nonWhitespaceString("The permission group identifier to delete."),
    }),
    outputSchema: extendObjectSchema(
      "The updated permission groups and details of the deleted group.",
      permissionGroupsSnapshotSchema,
      {
        deletedGroupId: s.nonWhitespaceString("The deleted permission group identifier."),
        affectedMemberIds: s.array(
          "The members returned to the default permission group.",
          s.nonWhitespaceString("An affected OOMOL team member identifier."),
        ),
      },
    ),
  }),
  defineProviderAction(service, {
    name: "add_member",
    operationType: "write",
    description: "Add an OOMOL user to the current team with the member role.",
    requiredScopes: [],
    inputSchema: s.object("The input payload for adding a member to the current OOMOL team.", {
      userId: s.nonWhitespaceString("The exact OOMOL user identifier to add."),
    }),
    outputSchema: s.object("Confirmation that the OOMOL team member was added.", {
      added: s.literal(true, { description: "Whether the member was added successfully." }),
      teamId: s.nonWhitespaceString("The current OOMOL team identifier."),
      userId: s.nonWhitespaceString("The OOMOL user identifier that was added."),
      role: s.literal("member", { description: "The role assigned to the new team member." }),
    }),
  }),
  defineProviderAction(service, {
    name: "list_connection_executions",
    operationType: "read",
    description: "List the execution records shown on an OOMOL Console Connection details page.",
    requiredScopes: [],
    inputSchema: s.object(
      "The filters used to list execution records for one current-team Connection.",
      {
        appId: s.nonWhitespaceString("The Connector App ID shown on the Connection details page."),
        action: s.nonWhitespaceString("Only return executions for this action name."),
        cursor: s.nonWhitespaceString("The cursor returned by the previous page."),
        limit: s.integer("The maximum number of execution records to return.", {
          minimum: 1,
          maximum: 100,
          default: 20,
        }),
        status: s.stringEnum("Only return executions with this result status.", ["success", "error"]),
      },
      { optional: ["action", "cursor", "status"] },
    ),
    outputSchema: s.object(
      "A paginated page of Connection execution records.",
      {
        data: s.array("The execution records visible to the current principal.", executionLogItemSchema),
        nextCursor: s.string("The cursor for loading the next page."),
      },
      { optional: ["nextCursor"] },
    ),
  }),
];
