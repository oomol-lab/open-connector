import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "n8n";

const idSchema = s.nonEmptyString("An n8n resource identifier.");
const workflowIdSchema = s.nonEmptyString("The n8n workflow identifier.");
const tagIdSchema = s.nonEmptyString("The n8n tag identifier.");
const executionIdSchema = s.anyOf("The execution ID, as returned by n8n or as a positive integer.", [
  s.positiveInteger("A numeric execution ID.", { maximum: Number.MAX_SAFE_INTEGER }),
  s.string("A decimal execution ID.", { pattern: "^0*[1-9][0-9]*$" }),
]);
const variableIdSchema = s.nonEmptyString("The n8n variable identifier.");
const dataTableIdSchema = s.nonEmptyString("The n8n data table identifier.");
const dataTableColumnIdSchema = s.nonEmptyString("The n8n data table column identifier.");
const cursorSchema = s.nonEmptyString("The cursor returned by a previous n8n list response.");
const limitSchema = s.integer("The maximum number of items to return.", { minimum: 1, maximum: 250 });
const dateTimeSchema = s.dateTime("An ISO 8601 timestamp returned by n8n.");
const nullableDateTimeSchema = s.nullable(dateTimeSchema);

const tagSchema = s.object(
  "An n8n tag.",
  {
    id: idSchema,
    name: s.nonEmptyString("The tag name."),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  },
  { optional: ["id", "createdAt", "updatedAt"] },
);

const workflowSchema = s.looseRequiredObject(
  "An n8n workflow object returned by the public API.",
  {
    id: workflowIdSchema,
    name: s.nonEmptyString("The workflow name."),
    active: s.boolean("Whether the workflow is active."),
    activeVersionId: s.nullable(s.nonEmptyString("ID of the published version.")),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    isArchived: s.boolean("Whether the workflow is archived."),
    versionId: s.nonEmptyString("The current workflow version identifier."),
    triggerCount: s.integer("The number of active trigger nodes in the workflow."),
    nodes: s.array("Workflow nodes returned by n8n.", s.looseObject("An n8n workflow node.")),
    connections: s.looseObject("Workflow connections keyed by node name."),
    settings: s.nullable(s.looseObject("Workflow settings returned by n8n.")),
    tags: s.array("Tags attached to the workflow.", tagSchema),
  },
  {
    optional: [
      "active",
      "activeVersionId",
      "createdAt",
      "updatedAt",
      "isArchived",
      "versionId",
      "triggerCount",
      "tags",
    ],
  },
);

const executionStatusSchema = s.stringEnum("An n8n execution status.", [
  "canceled",
  "crashed",
  "error",
  "new",
  "queued",
  "running",
  "success",
  "unknown",
  "waiting",
]);
const executionModeSchema = s.stringEnum("An n8n execution mode.", [
  "cli",
  "error",
  "integrated",
  "internal",
  "manual",
  "retry",
  "trigger",
  "webhook",
  "evaluation",
  "chat",
  "agent",
]);

const executionSchema = s.looseRequiredObject(
  "An n8n execution object returned by the public API.",
  {
    id: executionIdSchema,
    data: s.looseObject("Detailed execution data included when requested."),
    finished: s.boolean("Whether the execution has finished."),
    mode: executionModeSchema,
    retryOf: s.nullable({ ...executionIdSchema, description: "Original execution ID for a retry." }),
    retrySuccessId: s.nullable({ ...executionIdSchema, description: "ID of the successful retry." }),
    startedAt: nullableDateTimeSchema,
    stoppedAt: nullableDateTimeSchema,
    workflowId: s.anyOf("The workflow ID associated with the execution.", [
      s.integer("A numeric workflow ID."),
      s.string("A string workflow ID."),
    ]),
    waitTill: nullableDateTimeSchema,
    customData: s.looseObject("Custom execution data returned by n8n."),
    status: executionStatusSchema,
  },
  {
    optional: [
      "data",
      "finished",
      "mode",
      "retryOf",
      "retrySuccessId",
      "startedAt",
      "stoppedAt",
      "workflowId",
      "waitTill",
      "customData",
      "status",
    ],
  },
);

const workflowListOutputSchema = s.object("A page of n8n workflows.", {
  data: s.array("Workflows returned for the requested page.", workflowSchema),
  nextCursor: s.nullable(s.string("The cursor for the next page when present.")),
});

const executionListOutputSchema = s.object("A page of n8n executions.", {
  data: s.array("Executions returned for the requested page.", executionSchema),
  nextCursor: s.nullable(s.string("The cursor for the next page when present.")),
});

const tagListOutputSchema = s.object("A page of n8n tags.", {
  data: s.array("Tags returned for the requested page.", tagSchema),
  nextCursor: s.nullable(s.string("The cursor for the next page when present.")),
});

const tagRelationOutputSchema = s.object("The tags attached to the n8n resource.", {
  tags: s.array("Tags attached to the resource after the operation.", tagSchema),
});

const variableSchema = s.looseRequiredObject(
  "An n8n variable.",
  {
    id: variableIdSchema,
    key: s.nonEmptyString("The variable key."),
    value: s.string("The variable value."),
    type: s.string("The variable type returned by n8n."),
    projectId: s.nullable(s.string("The project identifier that owns the variable.")),
    project: s.looseObject("The project that owns the variable when returned by n8n."),
  },
  { optional: ["id", "type", "projectId", "project"] },
);

const variableListOutputSchema = s.object("A page of n8n variables.", {
  data: s.array("Variables returned for the requested page.", variableSchema),
  nextCursor: s.nullable(s.string("The cursor for the next page when present.")),
});

const dataTableColumnTypeSchema = s.stringEnum("The n8n data table column type.", [
  "string",
  "number",
  "boolean",
  "date",
]);
const dataTableColumnNameSchema = s.string({
  minLength: 1,
  maxLength: 63,
  pattern: "^[a-zA-Z][a-zA-Z0-9_]*$",
  description: "The data table column name.",
});

const dataTableColumnFields = {
  id: dataTableColumnIdSchema,
  name: s.nonEmptyString("The data table column name."),
  type: dataTableColumnTypeSchema,
  index: s.integer("The zero-based column position."),
};
const dataTableColumnSchema = s.looseRequiredObject("An n8n data table column.", {
  ...dataTableColumnFields,
  dataTableId: dataTableIdSchema,
});

const dataTableColumnListOutputSchema = s.array("Columns returned for the data table.", dataTableColumnSchema);

const dataTableSchema = s.looseRequiredObject("An n8n data table.", {
  id: dataTableIdSchema,
  name: s.nonEmptyString("The data table name."),
  columns: s.array("Columns in the data table.", s.looseRequiredObject("An embedded column.", dataTableColumnFields)),
  projectId: s.string("The project identifier that owns the data table."),
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
});

const dataTableListOutputSchema = s.object("A page of n8n data tables.", {
  data: s.array("Data tables returned for the requested page.", dataTableSchema),
  nextCursor: s.nullable(s.string("The cursor for the next page when present.")),
});

const rowIdSchema = s.integer("The row identifier generated by n8n.");
const dataTableRowSchema = s.looseRequiredObject(
  "An n8n data table row with user-defined columns.",
  { id: rowIdSchema, createdAt: dateTimeSchema, updatedAt: dateTimeSchema },
  { optional: ["createdAt", "updatedAt"] },
);
const dataTableRowListOutputSchema = s.object("A page of n8n data table rows.", {
  data: s.array("Rows returned for the requested page.", dataTableRowSchema),
  nextCursor: s.nullable(s.string("The cursor for the next page when present.")),
});
const dataTableInsertRowsOutputSchema = s.anyOf("An insert count, row identifiers or full rows.", [
  s.requiredObject("Insert result when returnType is count.", {
    success: s.literal(true),
    insertedRows: s.nonNegativeInteger("The number of inserted rows."),
  }),
  s.requiredObject("Legacy insert count.", {
    count: s.nonNegativeInteger("The number of inserted rows."),
  }),
  s.array("Full rows or just their IDs.", s.anyOf([dataTableRowSchema, rowIdSchema])),
]);
const dataTableWriteRowsOutputSchema = s.anyOf("An update or upsert result.", [
  s.boolean("Whether the row write operation succeeded."),
  s.array("Rows returned when returnData is true.", dataTableRowSchema),
  s.array(
    "Before and after states returned by a dry run.",
    s.looseRequiredObject("A preview row.", {
      id: s.nullable(rowIdSchema),
      createdAt: nullableDateTimeSchema,
      updatedAt: nullableDateTimeSchema,
      dryRunState: s.stringEnum("State of the previewed row.", ["before", "after"]),
    }),
  ),
]);
const dataTableDeletedOutputSchema = s.requiredObject("The deleted n8n data table identifier.", {
  id: dataTableIdSchema,
});
const dataTableColumnDeletedOutputSchema = s.requiredObject("The deleted n8n data table column identifier.", {
  id: dataTableColumnIdSchema,
});

const insightMetricSchema = s.requiredObject("An n8n insight metric value.", {
  value: s.number("The metric value."),
  deviation: s.nullable(s.number("The metric deviation compared to the previous period.")),
  unit: s.string("The metric unit returned by n8n."),
});
const insightsSummaryOutputSchema = s.looseRequiredObject("n8n insights summary metrics.", {
  total: insightMetricSchema,
  failed: insightMetricSchema,
  failureRate: insightMetricSchema,
  timeSaved: insightMetricSchema,
  averageRunTime: insightMetricSchema,
});

const workflowListInputSchema = s.object("Query parameters for listing n8n workflows.", {
  offset: s.nonNegativeInteger("The number of workflows to skip before collecting results."),
  active: s.boolean("Filter workflows by active state."),
  isArchived: s.boolean("Filter by archive state."),
  includeParentFolder: s.boolean("Include the parent folder reference."),
  sortBy: s.stringEnum("Workflow sort field.", [
    "id",
    "name",
    "createdAt",
    "updatedAt",
    "active",
    "isArchived",
    "triggerCount",
    "activeVersionId",
    "versionId",
    "versionCounter",
    "description",
    "sourceWorkflowId",
  ]),
  sortOrder: s.stringEnum("Workflow sort direction.", ["asc", "desc"]),
  customFields: s.looseObject("Custom fields to match by key."),
  tags: s.array(
    "Filter workflows by a comma-separated set of tag names.",
    s.nonEmptyString("A tag name to filter by."),
    {
      minItems: 1,
    },
  ),
  name: s.nonEmptyString("Filter workflows by name."),
  projectId: idSchema,
  excludePinnedData: s.boolean("Avoid retrieving pinned data."),
  limit: limitSchema,
  cursor: cursorSchema,
});

const transferWorkflowInputSchema = s.requiredObject("Input for transferring a workflow to another project.", {
  workflowId: workflowIdSchema,
  destinationProjectId: idSchema,
});

const transferCredentialInputSchema = s.requiredObject("Input for transferring a credential to another project.", {
  credentialId: idSchema,
  destinationProjectId: idSchema,
});

const workflowReadInputSchema = s.object(
  "Input for reading one n8n workflow.",
  {
    workflowId: workflowIdSchema,
    excludePinnedData: s.boolean("Avoid retrieving pinned data."),
  },
  { optional: ["excludePinnedData"] },
);

const workflowIdInputSchema = s.requiredObject("Input for a workflow operation.", {
  workflowId: workflowIdSchema,
});

const pageFields = { limit: limitSchema, cursor: cursorSchema };

function pageSchema(description: string, item: JsonSchema): JsonSchema {
  return s.requiredObject(description, {
    data: s.array("Results on this page.", item),
    nextCursor: s.nullable(cursorSchema),
  });
}

const workflowWriteFields = {
  name: s.nonEmptyString("The workflow name."),
  nodes: s.array(
    "Complete node list. Reference credentials by ID and name, not secret values.",
    s.looseObject("An n8n workflow node.", {
      name: s.string("Unique node name."),
      type: s.string("The registered node type."),
      typeVersion: s.number("Node type version."),
      position: s.array("Canvas coordinates.", s.number("A coordinate.")),
      parameters: s.looseObject("Node-specific parameters."),
      credentials: s.looseObject("Credential references keyed by type."),
    }),
  ),
  connections: s.looseObject("Connections keyed by source node name."),
  settings: s.looseObject("Workflow settings. Supply an empty object for defaults."),
  description: s.string("The workflow description."),
  nodeGroups: s.array(
    "Visual groups of nodes.",
    s.object(
      "A workflow node group.",
      {
        id: idSchema,
        name: s.string("The group name."),
        nodeIds: s.stringArray("Grouped node IDs."),
        description: s.string("Group description.", { maxLength: 155 }),
      },
      { optional: ["description"] },
    ),
  ),
  staticData: s.nullable(s.anyOf([s.looseObject("Stored workflow state."), s.string("JSON-encoded workflow state.")])),
  pinData: s.nullable(s.looseObject("Pinned sample data keyed by node name.")),
  parentFolderId: s.nullable(s.nonEmptyString("The parent folder ID. Use null for the project root.")),
  customFields: s.looseObject("Custom values keyed by field key."),
};
const requiredWorkflowFields = ["name", "nodes", "connections", "settings"];
const workflowWriteInputSchema = s.requiredObject("Input for creating an n8n workflow.", {
  workflow: s.object(
    "New workflow definition.",
    { ...workflowWriteFields, projectId: idSchema },
    { required: requiredWorkflowFields },
  ),
});
const workflowUpdateInputSchema = s.object(
  "Input for replacing an n8n workflow.",
  {
    workflowId: workflowIdSchema,
    workflow: s.object("Full editable workflow definition, not a partial patch.", workflowWriteFields, {
      required: requiredWorkflowFields,
    }),
    publishIfActive: s.boolean({
      description:
        "Republish only if already published. Requires workflow:activate and the workflow:publish project permission.",
      default: false,
    }),
  },
  { optional: ["publishIfActive"] },
);

const workflowVersionInputSchema = s.requiredObject("Input for reading one workflow version.", {
  workflowId: workflowIdSchema,
  workflowVersionId: idSchema,
});

const workflowPageInputSchema = s.object(
  "A page of workflow history or dependencies.",
  {
    workflowId: workflowIdSchema,
    ...pageFields,
  },
  { required: ["workflowId"] },
);
const versionFields = {
  workflowId: workflowIdSchema,
  versionId: idSchema,
  authors: s.string("Version authors."),
  name: s.nullableString("Version name."),
  description: s.nullableString("Version description."),
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
};
const workflowHistoryOutputSchema = pageSchema(
  "A page of workflow versions.",
  s.looseRequiredObject("Version metadata.", versionFields),
);
const workflowVersionOutputSchema = s.looseRequiredObject("A saved version with its graph.", {
  ...versionFields,
  nodes: workflowWriteFields.nodes,
  connections: workflowWriteFields.connections,
});
const publicationStatusSchema = s.looseRequiredObject("Latest workflow publication.", {
  status: s.stringEnum("Publication state.", ["in_progress", "published", "partial", "failed", "not_published"]),
  versionId: s.nullable(idSchema),
  liveVersionId: s.nullable(idSchema),
  pendingVersionId: s.nullable(idSchema),
  errorMessage: s.nullableString("Publication error, if any."),
  triggers: s.array(
    "Activation results by trigger.",
    s.looseRequiredObject("Trigger result.", {
      nodeId: idSchema,
      status: s.stringEnum("Trigger status.", ["activated", "failed"]),
      errorMessage: s.nullableString("Trigger error, if any."),
    }),
  ),
});
const dependencyListOutputSchema = s.requiredObject("A page of upstream and downstream dependencies.", {
  data: s.array(
    "Dependencies visible to the caller.",
    s.object(
      "A linked n8n resource.",
      {
        id: idSchema,
        name: s.string("Resource name."),
        type: s.stringEnum("Relation to this resource.", [
          "agent",
          "credential",
          "dataTable",
          "errorWorkflow",
          "errorWorkflowParent",
          "parentWorkflow",
          "subWorkflow",
        ]),
        projectId: idSchema,
      },
      { optional: ["projectId"] },
    ),
  ),
  nextCursor: s.nullable(cursorSchema),
  inaccessibleCount: s.nonNegativeInteger("Linked resources hidden from the caller."),
});

const paginationInputSchema = s.object("Cursor pagination for an n8n list.", pageFields);
const credentialNameSchema = s.nonEmptyString("The credential name.");
const credentialTypeSchema = s.nonEmptyString("The registered n8n credential type, for example githubApi.");
const credentialDescriptionSchema = s.nullable(
  s.string("A plain-text description without secret values.", { maxLength: 512 }),
);
const credentialSchema = s.object(
  "Credential metadata without stored values.",
  {
    id: idSchema,
    name: credentialNameSchema,
    type: credentialTypeSchema,
    description: credentialDescriptionSchema,
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    isManaged: s.boolean("Whether n8n manages this credential."),
    isGlobal: s.boolean("Whether the credential is available globally."),
    isResolvable: s.boolean("Whether the credential has resolvable fields."),
    resolvableAllowFallback: s.boolean("Whether fallback is allowed."),
    resolverId: s.nullable(idSchema),
    usageScope: s.stringEnum("Credential usage scope.", ["project", "instance"]),
    shared: s.array(
      "Projects sharing this credential.",
      s.object(
        "Shared project metadata.",
        {
          id: idSchema,
          name: s.string("Project name."),
          role: s.string("Sharing role."),
          createdAt: dateTimeSchema,
          updatedAt: dateTimeSchema,
        },
        { optional: ["name", "role", "createdAt", "updatedAt"] },
      ),
    ),
  },
  { required: ["id", "name", "type"] },
);

const credentialIdInputSchema = s.requiredObject("Input for a credential operation.", { credentialId: idSchema });
const credentialFields = {
  name: credentialNameSchema,
  type: credentialTypeSchema,
  description: credentialDescriptionSchema,
  isResolvable: s.boolean("Whether n8n may resolve this credential dynamically."),
  data: {
    ...s.looseObject("Write-only credential fields matching get_credential_schema. Never embed these in a workflow."),
    writeOnly: true,
  },
};

const credentialCreateInputSchema = s.requiredObject("Input for creating an n8n credential.", {
  credential: s.object(
    "New credential in a specified project or the caller's personal project.",
    {
      ...credentialFields,
      projectId: idSchema,
      id: s.string("Optional unused credential ID.", { minLength: 1, maxLength: 16, pattern: "^[a-zA-Z0-9_-]+$" }),
    },
    { required: ["name", "type", "data"] },
  ),
});

const credentialUpdateInputSchema = s.requiredObject("Input for updating an n8n credential.", {
  credentialId: idSchema,
  credential: s.object(
    "Only include fields to change. Supplying data replaces stored values unless isPartialData is true.",
    {
      ...credentialFields,
      isGlobal: s.boolean("Whether the credential is available globally."),
      isPartialData: s.boolean("Merge the supplied fields into the stored data instead of replacing it."),
    },
    { minProperties: 1, dependentRequired: { type: ["data"], isPartialData: ["data"] } },
  ),
});

const credentialSchemaInputSchema = s.requiredObject("Input for reading a credential type schema.", {
  credentialTypeName: credentialTypeSchema,
});
const credentialTypeOutputSchema = s.looseRequiredObject(
  "JSON Schema for a credential type, not an instance's values.",
  {
    type: s.literal("object"),
    properties: s.looseObject("Field definitions by name."),
    required: s.stringArray("Required fields."),
  },
);

const projectIdInputSchema = s.requiredObject("Input for a project operation.", {
  projectId: idSchema,
});
const projectNameSchema = s.string("The project name.", { minLength: 1, maxLength: 255 });
const projectSchema = s.looseRequiredObject(
  "An n8n project.",
  {
    id: idSchema,
    name: projectNameSchema,
    type: s.stringEnum("Project type.", ["personal", "team"]),
    description: s.nullableString("Project description."),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  },
  { optional: ["type", "description", "createdAt", "updatedAt"] },
);

const projectWriteInputSchema = s.requiredObject("Input for creating an n8n project.", {
  project: s.object(
    "A new team project.",
    {
      name: projectNameSchema,
      id: s.string("Optional unused project ID.", { minLength: 1, maxLength: 36 }),
      description: s.nullable(s.string("Project description.", { maxLength: 512 })),
      icon: s.nullable(
        s.object(
          "Project icon.",
          {
            type: s.stringEnum("Icon type.", ["emoji", "icon"]),
            value: s.nonEmptyString("Icon value."),
            color: s.string("Icon color."),
          },
          { optional: ["color"] },
        ),
      ),
      customTelemetryTags: s.array(
        "Custom project telemetry tags.",
        s.requiredObject("A key-value pair.", {
          key: s.nonEmptyString("Tag key."),
          value: s.string("Tag value."),
        }),
      ),
    },
    { required: ["name"] },
  ),
});
const projectUpdateInputSchema = s.requiredObject("Input for renaming a project.", {
  projectId: idSchema,
  project: s.requiredObject("The new project name.", { name: projectNameSchema }),
});
const projectUsersInputSchema = s.object(
  "List users in a project.",
  {
    projectId: idSchema,
    ...pageFields,
  },
  { required: ["projectId"] },
);

const folderNameSchema = s.string("The folder name.", { minLength: 1, maxLength: 128 });
const folderFields = { name: folderNameSchema, parentFolderId: s.string("Parent folder ID.", { maxLength: 36 }) };
const folderSchema = s.looseRequiredObject(
  "An n8n folder.",
  {
    id: idSchema,
    name: folderNameSchema,
    parentFolderId: s.nullable(idSchema),
    totalSubFolders: s.nonNegativeInteger("Nested folders."),
    totalWorkflows: s.nonNegativeInteger("Contained workflows."),
  },
  { optional: ["name", "parentFolderId", "totalSubFolders", "totalWorkflows"] },
);

const folderIdInputSchema = s.requiredObject("Input for a folder operation.", {
  projectId: idSchema,
  folderId: idSchema,
});

const folderListInputSchema = s.object(
  "Query parameters for listing folders in an n8n project.",
  {
    projectId: idSchema,
    filter: s.object("Match folders by parent, name or tags.", {
      parentFolderId: s.string("Parent folder ID."),
      name: s.string("Folder name."),
      tags: s.stringArray("Folder tags."),
      excludeFolderIdAndDescendants: idSchema,
    }),
    select: s.array(
      "Folder fields to include.",
      s.stringEnum("Folder field.", [
        "id",
        "name",
        "createdAt",
        "updatedAt",
        "project",
        "tags",
        "parentFolder",
        "workflowCount",
        "agentCount",
        "resourceType",
        "subFolderCount",
        "path",
      ]),
      { minItems: 1 },
    ),
    sortBy: s.stringEnum("Folder sort expression.", [
      "name:asc",
      "name:desc",
      "createdAt:asc",
      "createdAt:desc",
      "updatedAt:asc",
      "updatedAt:desc",
    ]),
    skip: s.nonNegativeInteger("Number of folders to skip."),
    take: s.positiveInteger("Number of folders to return."),
  },
  { optional: ["filter", "select", "sortBy", "skip", "take"] },
);

const folderCreateInputSchema = s.requiredObject("Input for creating an n8n folder.", {
  projectId: idSchema,
  folder: s.object("The new folder.", folderFields, { required: ["name"] }),
});

const folderUpdateInputSchema = s.requiredObject("Input for updating an n8n folder.", {
  projectId: idSchema,
  folderId: idSchema,
  folder: s.object("Rename or move the folder.", folderFields, { minProperties: 1 }),
});

const folderDeleteInputSchema = s.object(
  "Input for deleting an n8n folder.",
  {
    projectId: idSchema,
    folderId: idSchema,
    transferToFolderId: s.string("Move contents to this folder before deletion.", { minLength: 1, maxLength: 36 }),
  },
  { optional: ["transferToFolderId"] },
);

const userSchema = s.looseRequiredObject(
  "An n8n user or project member.",
  {
    id: idSchema,
    email: s.nullableString("Email address."),
    firstName: s.nullableString("First name."),
    lastName: s.nullableString("Last name."),
    role: s.nullableString("User or project role."),
  },
  { optional: ["role"] },
);
const userListInputSchema = s.object(
  "Query parameters for listing n8n users.",
  {
    limit: limitSchema,
    cursor: cursorSchema,
    projectId: idSchema,
    includeRole: s.boolean("Whether to include the user's role."),
  },
  { optional: ["limit", "cursor", "projectId", "includeRole"] },
);

const userIdInputSchema = s.object(
  "Input for reading one n8n user.",
  {
    userId: s.nonEmptyString("User ID or email address."),
    includeRole: s.boolean("Whether to include the user's role."),
  },
  { optional: ["includeRole"] },
);

const auditInputSchema = s.object(
  "Options for generating an n8n security audit.",
  {
    categories: s.array(
      "Audit categories to run.",
      s.stringEnum("Audit category.", ["credentials", "database", "nodes", "filesystem", "instance"]),
      { minItems: 1, uniqueItems: true },
    ),
    daysAbandonedWorkflow: s.integer("Days after which an inactive workflow is considered abandoned.", { minimum: 1 }),
  },
  { optional: ["categories", "daysAbandonedWorkflow"] },
);

const discoverInputSchema = s.object(
  "Filters for discovering capabilities available to the current n8n API key.",
  {
    include: s.stringEnum("Include additional capability data.", ["schemas"]),
    resource: s.nonEmptyString("Filter to one n8n API resource."),
    operation: s.nonEmptyString("Filter to one n8n API operation."),
  },
  { optional: ["include", "resource", "operation"] },
);

const discoverOutputSchema = s.requiredObject("Capabilities visible to this n8n API key.", {
  data: s.looseRequiredObject(
    "Capability map.",
    {
      scopes: s.stringArray("Scopes granted by n8n."),
      resources: s.record(
        "Resources keyed by name.",
        s.looseRequiredObject("Available resource operations.", {
          operations: s.stringArray("Allowed operations."),
          endpoints: s.array(
            "Available API endpoints.",
            s.looseRequiredObject(
              "An API endpoint.",
              {
                method: s.string("HTTP method."),
                path: s.string("Endpoint path."),
                operationId: s.string("API operation ID."),
                requestSchema: s.looseObject("Request schema if requested and available."),
              },
              { optional: ["requestSchema"] },
            ),
          ),
        }),
      ),
      filters: s.looseObject("Available filters."),
      specUrl: s.string("URL of the API specification."),
    },
    { optional: ["filters", "specUrl"] },
  ),
});
const auditOutputSchema = s.anyOf("n8n security audit findings.", [
  s.record(
    "Reports keyed by report name.",
    s.looseRequiredObject("One risk report.", {
      risk: s.string("Audit category."),
      sections: s.array(
        "Findings and recommendations.",
        s.looseRequiredObject("An audit finding.", {
          title: s.string("Finding title."),
          description: s.string("Details."),
          recommendation: s.string("Recommended action."),
        }),
      ),
    }),
  ),
  s.array("No findings.", s.unknown("No entries."), { maxItems: 0 }),
]);
const communityPackagesOutputSchema = s.array(
  "Installed n8n community packages.",
  s.looseRequiredObject(
    "A community package.",
    {
      packageName: s.string("npm package name."),
      installedVersion: s.string("Installed version."),
      installedNodes: s.array("Installed nodes.", s.looseObject("Node metadata.")),
      updateAvailable: s.string("Available version."),
      failedLoading: s.boolean("Whether loading failed."),
    },
    { optional: ["updateAvailable", "failedLoading"] },
  ),
);

const activateWorkflowInputSchema = s.object(
  "Input for activating or publishing one n8n workflow.",
  {
    workflowId: workflowIdSchema,
    versionId: s.nonEmptyString("The specific workflow version ID to activate."),
    name: s.nonEmptyString("An optional name for the workflow version."),
    description: s.nonEmptyString("An optional description for the workflow version."),
  },
  { optional: ["versionId", "name", "description"] },
);

const executionListInputSchema = s.object(
  "Query parameters for listing n8n executions.",
  {
    includeData: s.boolean("Whether to include detailed execution data."),
    redactExecutionData: s.boolean("Whether to redact execution data in the response."),
    status: executionStatusSchema,
    workflowId: idSchema,
    projectId: idSchema,
    startedAfter: dateTimeSchema,
    startedBefore: dateTimeSchema,
    ignoreDataSizeLimit: s.boolean("Whether to return execution data beyond the configured size limit."),
    limit: limitSchema,
    cursor: cursorSchema,
  },
  {
    optional: [
      "includeData",
      "redactExecutionData",
      "status",
      "workflowId",
      "projectId",
      "startedAfter",
      "startedBefore",
      "ignoreDataSizeLimit",
      "limit",
      "cursor",
    ],
  },
);

const executionReadInputSchema = s.object(
  "Input for reading one n8n execution.",
  {
    executionId: executionIdSchema,
    includeData: s.boolean("Whether to include detailed execution data."),
    redactExecutionData: s.boolean("Whether to redact execution data in the response."),
    ignoreDataSizeLimit: s.boolean("Whether to return execution data beyond the configured size limit."),
  },
  { optional: ["includeData", "redactExecutionData", "ignoreDataSizeLimit"] },
);

const executionIdInputSchema = s.requiredObject("Input for an execution operation.", {
  executionId: executionIdSchema,
});

const stopExecutionsInputSchema = s.object(
  "Filters for stopping multiple n8n executions.",
  {
    status: s.array(
      "Execution statuses to stop.",
      s.stringEnum("An execution status.", ["queued", "running", "waiting"]),
      { minItems: 1 },
    ),
    workflowId: s.nonWhitespaceString(
      "Limit stopping to one workflow. Omit this field or use `all` to stop matches across all accessible workflows.",
    ),
    startedAfter: dateTimeSchema,
    startedBefore: dateTimeSchema,
  },
  { required: ["status"], optional: ["workflowId", "startedAfter", "startedBefore"] },
);

const retryExecutionInputSchema = s.object(
  "Input for retrying one n8n execution.",
  {
    executionId: executionIdSchema,
    loadWorkflow: s.boolean(
      "Whether to retry with the currently saved workflow instead of the workflow saved at execution time.",
    ),
  },
  { optional: ["loadWorkflow"] },
);

const tagListInputSchema = s.object(
  "Query parameters for listing n8n tags.",
  {
    limit: limitSchema,
    cursor: cursorSchema,
  },
  { optional: ["limit", "cursor"] },
);

// n8n maps tag validation failures to the same 409 as a duplicate name.
const tagNameSchema = s.nonWhitespaceString("Tag name, up to 24 characters.", { maxLength: 24 });
const tagInputSchema = s.requiredObject("Input for creating an n8n tag.", {
  name: tagNameSchema,
});

const updateTagInputSchema = s.requiredObject("Input for updating an n8n tag.", {
  tagId: tagIdSchema,
  name: tagNameSchema,
});

const tagIdInputSchema = s.requiredObject("Input for an n8n tag operation.", {
  tagId: tagIdSchema,
});

const workflowTagsInputSchema = s.requiredObject("Input for reading workflow tags.", {
  workflowId: workflowIdSchema,
});

const updateWorkflowTagsInputSchema = s.requiredObject("Input for replacing workflow tags.", {
  workflowId: workflowIdSchema,
  tagIds: s.array("Tag IDs to attach to the workflow.", tagIdSchema),
});

const executionTagsInputSchema = s.requiredObject("Input for reading execution tags.", {
  executionId: executionIdSchema,
});

const updateExecutionTagsInputSchema = s.requiredObject("Input for replacing execution tags.", {
  executionId: executionIdSchema,
  tagIds: s.array("Tag IDs to attach to the execution.", tagIdSchema),
});

const variableListInputSchema = s.object(
  "Query parameters for listing n8n variables.",
  {
    projectId: idSchema,
    state: s.stringEnum("Filter variables by state.", ["empty"]),
    limit: limitSchema,
    cursor: cursorSchema,
  },
  { optional: ["projectId", "state", "limit", "cursor"] },
);

const variableInputSchema = s.object(
  "Input for creating an n8n variable.",
  {
    key: s.nonEmptyString("The variable key."),
    value: s.string("The variable value."),
    projectId: idSchema,
  },
  { optional: ["projectId"] },
);

const updateVariableInputSchema = s.requiredObject("Input for updating an n8n variable.", {
  variableId: variableIdSchema,
  key: s.nonEmptyString("The variable key."),
  value: s.string("The variable value."),
});

const variableIdInputSchema = s.requiredObject("Input for deleting an n8n variable.", {
  variableId: variableIdSchema,
});

const dataTableFilterConditionSchema = s.requiredObject("A condition in an n8n data table row filter.", {
  columnName: s.nonEmptyString("The column name to filter."),
  condition: s.stringEnum("The filter comparison condition.", ["eq", "neq", "like", "ilike", "gt", "gte", "lt", "lte"]),
  value: s.unknown("The value to compare against."),
});
const dataTableFilterSchema = s.object(
  "Structured n8n data table filter conditions.",
  {
    type: s.stringEnum("Whether all filters or any filter must match.", ["and", "or"]),
    filters: s.array("Filter conditions.", dataTableFilterConditionSchema, { minItems: 1 }),
  },
  { optional: ["type"] },
);

const dataTableListInputSchema = s.object(
  "Query parameters for listing n8n data tables.",
  {
    filter: s.looseObject("Filter conditions accepted by n8n."),
    sortBy: s.nonEmptyString("Sort format such as field:asc or field:desc."),
    limit: limitSchema,
    cursor: cursorSchema,
  },
  { optional: ["filter", "sortBy", "limit", "cursor"] },
);

const dataTableColumnInputSchema = s.requiredObject("Input for a data table column definition.", {
  name: dataTableColumnNameSchema,
  type: dataTableColumnTypeSchema,
});

const createDataTableInputSchema = s.object(
  "Input for creating an n8n data table.",
  {
    name: s.string({ minLength: 1, maxLength: 128, description: "The data table name." }),
    columns: s.array("Columns to create in the table.", dataTableColumnInputSchema, { minItems: 1 }),
    projectId: idSchema,
  },
  { optional: ["projectId"] },
);

const dataTableIdInputSchema = s.requiredObject("Input for a data table operation.", {
  dataTableId: dataTableIdSchema,
});

const updateDataTableInputSchema = s.requiredObject("Input for updating an n8n data table.", {
  dataTableId: dataTableIdSchema,
  name: s.string({ minLength: 1, maxLength: 128, description: "The new data table name." }),
});

const createDataTableColumnInputSchema = s.object(
  "Input for adding a column to an n8n data table.",
  {
    dataTableId: dataTableIdSchema,
    name: dataTableColumnNameSchema,
    type: dataTableColumnTypeSchema,
    index: s.nonNegativeInteger("The zero-based column position."),
  },
  { optional: ["index"] },
);

const updateDataTableColumnInputSchema = {
  ...s.object(
    "Input for updating an n8n data table column.",
    {
      dataTableId: dataTableIdSchema,
      columnId: dataTableColumnIdSchema,
      name: dataTableColumnNameSchema,
      index: s.nonNegativeInteger("The new zero-based column position."),
    },
    { optional: ["name", "index"] },
  ),
  anyOf: [{ required: ["name"] }, { required: ["index"] }],
} satisfies JsonSchema;

const dataTableColumnIdInputSchema = s.requiredObject("Input for a data table column operation.", {
  dataTableId: dataTableIdSchema,
  columnId: dataTableColumnIdSchema,
});

const dataTableRowsListInputSchema = s.object(
  "Query parameters for listing n8n data table rows.",
  {
    dataTableId: dataTableIdSchema,
    filter: dataTableFilterSchema,
    sortBy: s.nonEmptyString("Sort format such as columnName:asc or columnName:desc."),
    search: s.nonEmptyString("Search text across string columns."),
    limit: limitSchema,
    cursor: cursorSchema,
  },
  { optional: ["filter", "sortBy", "search", "limit", "cursor"] },
);

const deleteDataTableRowsInputSchema = s.object(
  "Input for deleting matching rows from an n8n data table.",
  {
    dataTableId: dataTableIdSchema,
    filter: dataTableFilterSchema,
    returnData: s.boolean("Whether to return the deleted rows."),
    dryRun: s.boolean("Preview matching rows without deleting them."),
  },
  { required: ["dataTableId", "filter"], optional: ["returnData", "dryRun"] },
);

const clearDataTableRowsInputSchema = s.requiredObject("Input for clearing all rows from an n8n data table.", {
  dataTableId: dataTableIdSchema,
});

const dataTableRowDataSchema = s.object(
  "A data table row keyed by column name.",
  {},
  {
    propertyNames: dataTableColumnNameSchema,
    additionalProperties: s.nullable(s.anyOf([s.string(), s.number(), s.boolean()])),
  },
);
const rowChangesSchema = { ...dataTableRowDataSchema, minProperties: 1 };

const insertDataTableRowsInputSchema = s.object(
  "Input for inserting rows into an n8n data table.",
  {
    dataTableId: dataTableIdSchema,
    data: s.array("Rows to insert.", dataTableRowDataSchema, { minItems: 1 }),
    returnType: s.stringEnum("How much data n8n should return after insertion.", ["count", "id", "all"]),
  },
  { optional: ["returnType"] },
);

const updateDataTableRowsInputSchema = s.object(
  "Input for updating rows in an n8n data table.",
  {
    dataTableId: dataTableIdSchema,
    filter: dataTableFilterSchema,
    data: rowChangesSchema,
    returnData: s.boolean("Whether n8n should return updated rows."),
    dryRun: s.boolean("Preview matching updates without persisting changes."),
  },
  { optional: ["returnData", "dryRun"] },
);

const upsertDataTableRowInputSchema = s.object(
  "Input for upserting one row in an n8n data table.",
  {
    dataTableId: dataTableIdSchema,
    filter: dataTableFilterSchema,
    data: rowChangesSchema,
    returnData: s.boolean("Whether n8n should return the upserted row."),
    dryRun: s.boolean("Preview the upsert without persisting changes."),
  },
  { optional: ["returnData", "dryRun"] },
);

const dataTableRowsDeletedOutputSchema = dataTableWriteRowsOutputSchema;
const dataTableRowsClearedOutputSchema = s.requiredObject("The number of rows removed from the data table.", {
  deletedCount: s.nonNegativeInteger("The number of deleted rows."),
});

const testRunStatusSchema = s.stringEnum("An n8n evaluation test-run status.", [
  "new",
  "running",
  "completed",
  "error",
  "cancelled",
]);
const testCaseStatusSchema = s.stringEnum("An n8n evaluation test-case status.", [
  "new",
  "running",
  "evaluation_running",
  "success",
  "error",
  "warning",
  "cancelled",
]);
const testRunSchema = s.looseRequiredObject("An n8n evaluation test run.", {
  id: idSchema,
  status: testRunStatusSchema,
  runAt: nullableDateTimeSchema,
  completedAt: nullableDateTimeSchema,
  metrics: s.nullable(s.looseObject("Aggregated evaluation metrics.")),
  errorCode: s.nullableString("Evaluation error code."),
  errorDetails: s.nullable(s.looseObject("Evaluation error details.")),
  finalResult: s.nullable(s.stringEnum("Overall evaluation result.", ["success", "error", "warning"])),
  testCaseCount: s.nonNegativeInteger("Number of test cases in the run."),
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
});
const testRunListOutputSchema = pageSchema("A page of evaluation test runs.", testRunSchema);
const testRunCreateOutputSchema = s.looseRequiredObject("A newly created evaluation test run.", {
  id: idSchema,
  status: testRunStatusSchema,
  createdAt: dateTimeSchema,
});
const testRunCaseSchema = s.looseRequiredObject("An evaluation test-case result.", {
  id: idSchema,
  status: testCaseStatusSchema,
  runAt: nullableDateTimeSchema,
  completedAt: nullableDateTimeSchema,
  metrics: s.nullable(s.looseObject("Test-case metrics.")),
  errorCode: s.nullableString("Test-case error code."),
  errorDetails: s.nullable(s.looseObject("Test-case error details.")),
  inputs: s.nullable(s.looseObject("Test-case input data.")),
  outputs: s.nullable(s.looseObject("Test-case output data.")),
  executionId: s.nullable(executionIdSchema),
});
const testRunCasesOutputSchema = pageSchema("A page of evaluation test-case results.", testRunCaseSchema);
const testRunCancelOutputSchema = s.requiredObject("The cancelled evaluation test run.", {
  id: idSchema,
  status: s.stringEnum("Cancellation status.", ["cancelled"]),
});

const insightsSummaryInputSchema = s.object(
  "Query parameters for retrieving n8n insights summary metrics.",
  {
    startDate: dateTimeSchema,
    endDate: dateTimeSchema,
    projectId: idSchema,
  },
  { optional: ["startDate", "endDate", "projectId"] },
);

export const n8nActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_workflows",
    operationType: "read",
    requiredScopes: ["workflow:list"],
    description: "List n8n workflows with optional filters, offset pagination and cursor pagination.",
    inputSchema: workflowListInputSchema,
    outputSchema: workflowListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_workflow",
    operationType: "read",
    requiredScopes: ["workflow:read"],
    providerPermissions: ["workflow:read"],
    description: "Retrieve one n8n workflow by ID.",
    inputSchema: workflowReadInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "create_workflow",
    operationType: "write",
    requiredScopes: ["workflow:create"],
    description: "Create a workflow in a project or folder without publishing it.",
    inputSchema: workflowWriteInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "update_workflow",
    operationType: "write",
    requiredScopes: ["workflow:update"],
    providerPermissions: ["workflow:update"],
    description:
      "Replace a workflow definition. Saves a draft by default; opt in to republish an already published workflow.",
    inputSchema: workflowUpdateInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "delete_workflow",
    operationType: "destructive",
    requiredScopes: ["workflow:delete"],
    providerPermissions: ["workflow:delete"],
    description:
      "Permanently delete an n8n workflow. Check dependencies and archive it first if required by the instance.",
    inputSchema: workflowIdInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "transfer_workflow",
    operationType: "write",
    requiredScopes: ["workflow:move"],
    description: "Transfer a workflow to another n8n project.",
    inputSchema: transferWorkflowInputSchema,
    outputSchema: s.requiredObject("The transferred workflow reference.", {
      workflowId: workflowIdSchema,
      destinationProjectId: idSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_workflow_history",
    operationType: "read",
    requiredScopes: ["workflow:read"],
    providerPermissions: ["workflow:read"],
    description: "List saved versions of an n8n workflow with cursor pagination.",
    inputSchema: workflowPageInputSchema,
    outputSchema: workflowHistoryOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_workflow_version",
    operationType: "read",
    requiredScopes: ["workflow:read"],
    providerPermissions: ["workflow:read"],
    description: "Read a historical workflow version including its nodes and connections.",
    inputSchema: workflowVersionInputSchema,
    outputSchema: workflowVersionOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_workflow_dependencies",
    operationType: "read",
    requiredScopes: ["workflow:read"],
    providerPermissions: ["workflow:read"],
    description: "List linked credentials, tables, workflows and agents for a workflow.",
    inputSchema: workflowPageInputSchema,
    outputSchema: dependencyListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "publish_workflow",
    operationType: "write",
    requiredScopes: ["workflow:activate"],
    providerPermissions: ["workflow:publish"],
    description:
      "Publish a workflow or a specific saved version. Check publication status for asynchronous trigger activation.",
    inputSchema: activateWorkflowInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "unpublish_workflow",
    operationType: "destructive",
    requiredScopes: ["workflow:deactivate"],
    providerPermissions: ["workflow:unpublish"],
    description: "Unpublish a workflow and stop its triggers.",
    inputSchema: workflowIdInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "get_workflow_publication_status",
    operationType: "read",
    requiredScopes: ["workflow:read"],
    providerPermissions: ["workflow:read"],
    description:
      "Inspect trigger activation for the latest publication. Requires an instance with asynchronous publishing.",
    inputSchema: workflowIdInputSchema,
    outputSchema: publicationStatusSchema,
  }),
  defineProviderAction(service, {
    name: "activate_workflow",
    operationType: "write",
    requiredScopes: ["workflow:activate"],
    providerPermissions: ["workflow:publish"],
    description: "Activate a workflow through the legacy endpoint. For newer instances use publish_workflow.",
    inputSchema: activateWorkflowInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "deactivate_workflow",
    operationType: "destructive",
    requiredScopes: ["workflow:deactivate"],
    providerPermissions: ["workflow:unpublish"],
    description: "Deactivate a workflow through the legacy endpoint. For newer instances use unpublish_workflow.",
    inputSchema: workflowIdInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "archive_workflow",
    operationType: "destructive",
    requiredScopes: ["workflow:delete"],
    providerPermissions: ["workflow:delete"],
    description: "Archive an n8n workflow.",
    inputSchema: workflowIdInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "unarchive_workflow",
    operationType: "write",
    requiredScopes: ["workflow:delete"],
    providerPermissions: ["workflow:delete"],
    description: "Unarchive an n8n workflow.",
    inputSchema: workflowIdInputSchema,
    outputSchema: workflowSchema,
  }),
  defineProviderAction(service, {
    name: "list_credentials",
    operationType: "read",
    requiredScopes: ["credential:list"],
    description: "List credential metadata and project shares without secret values.",
    inputSchema: paginationInputSchema,
    outputSchema: pageSchema("A page of credential metadata.", credentialSchema),
  }),
  defineProviderAction(service, {
    name: "get_credential",
    operationType: "read",
    requiredScopes: ["credential:read"],
    providerPermissions: ["credential:read"],
    description: "Get credential metadata by ID without stored values.",
    inputSchema: credentialIdInputSchema,
    outputSchema: credentialSchema,
  }),
  defineProviderAction(service, {
    name: "get_credential_schema",
    operationType: "read",
    description: "Get the JSON Schema for the fields of an n8n credential type.",
    inputSchema: credentialSchemaInputSchema,
    outputSchema: credentialTypeOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_credential_dependencies",
    operationType: "read",
    requiredScopes: ["credential:read"],
    providerPermissions: ["credential:read"],
    description: "List workflows and agents that use a credential before changing or deleting it.",
    inputSchema: s.object(
      "A page of credential dependencies.",
      { credentialId: idSchema, ...pageFields },
      { required: ["credentialId"] },
    ),
    outputSchema: dependencyListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_credential",
    operationType: "write",
    requiredScopes: ["credential:create"],
    description: "Create an n8n credential from write-only data and return metadata only.",
    inputSchema: credentialCreateInputSchema,
    outputSchema: credentialSchema,
  }),
  defineProviderAction(service, {
    name: "update_credential",
    operationType: "write",
    requiredScopes: ["credential:update"],
    providerPermissions: ["credential:update"],
    description:
      "Patch credential metadata or rotate its data. Set credential.isPartialData to merge data instead of replacing it.",
    inputSchema: credentialUpdateInputSchema,
    outputSchema: credentialSchema,
  }),
  defineProviderAction(service, {
    name: "test_credential",
    operationType: "write",
    requiredScopes: ["credential:read"],
    providerPermissions: ["credential:read"],
    description: "Ask n8n to contact the external service using a stored credential. Returns only the test status.",
    inputSchema: credentialIdInputSchema,
    outputSchema: s.requiredObject("Credential test result.", {
      status: s.stringEnum("Connection status.", ["OK", "Error"]),
    }),
  }),
  defineProviderAction(service, {
    name: "delete_credential",
    operationType: "destructive",
    requiredScopes: ["credential:delete"],
    providerPermissions: ["credential:delete"],
    description: "Delete a credential. Workflows using it may stop working.",
    inputSchema: credentialIdInputSchema,
    outputSchema: credentialSchema,
  }),
  defineProviderAction(service, {
    name: "transfer_credential",
    operationType: "write",
    requiredScopes: ["credential:move"],
    description: "Transfer a credential to another n8n project.",
    inputSchema: transferCredentialInputSchema,
    outputSchema: s.requiredObject("The transferred credential reference.", {
      credentialId: idSchema,
      destinationProjectId: idSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "list_executions",
    operationType: "read",
    requiredScopes: ["execution:list"],
    description: "List n8n executions with optional status, workflow, project, time and data-size filters.",
    inputSchema: executionListInputSchema,
    outputSchema: executionListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_execution",
    operationType: "read",
    requiredScopes: ["execution:read"],
    description: "Retrieve one n8n execution by ID.",
    inputSchema: executionReadInputSchema,
    outputSchema: executionSchema,
  }),
  defineProviderAction(service, {
    name: "delete_execution",
    operationType: "destructive",
    requiredScopes: ["execution:delete"],
    description: "Delete one n8n execution record.",
    inputSchema: executionIdInputSchema,
    outputSchema: executionSchema,
  }),
  defineProviderAction(service, {
    name: "retry_execution",
    operationType: "write",
    requiredScopes: ["execution:retry"],
    description: "Retry one n8n execution.",
    inputSchema: retryExecutionInputSchema,
    outputSchema: executionSchema,
  }),
  defineProviderAction(service, {
    name: "stop_execution",
    operationType: "destructive",
    requiredScopes: ["execution:stop"],
    description: "Stop one running n8n execution.",
    inputSchema: executionIdInputSchema,
    outputSchema: s.looseRequiredObject(
      "The stopped execution.",
      {
        mode: executionModeSchema,
        startedAt: dateTimeSchema,
        stoppedAt: dateTimeSchema,
        finished: s.boolean("Whether the execution ran to completion."),
        status: executionStatusSchema,
      },
      { optional: ["stoppedAt"] },
    ),
  }),
  defineProviderAction(service, {
    name: "stop_executions",
    operationType: "destructive",
    requiredScopes: ["execution:stop"],
    description: "Stop multiple n8n executions using status and time filters.",
    inputSchema: stopExecutionsInputSchema,
    outputSchema: s.requiredObject("The number of stopped executions.", {
      stopped: s.nonNegativeInteger("The number of executions stopped."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_tags",
    operationType: "read",
    requiredScopes: ["tag:list"],
    description: "List n8n tags with cursor pagination.",
    inputSchema: tagListInputSchema,
    outputSchema: tagListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_tag",
    operationType: "read",
    requiredScopes: ["tag:read"],
    description: "Get an n8n tag by ID.",
    inputSchema: tagIdInputSchema,
    outputSchema: tagSchema,
  }),
  defineProviderAction(service, {
    name: "create_tag",
    operationType: "write",
    requiredScopes: ["tag:create"],
    description: "Create an n8n tag.",
    inputSchema: tagInputSchema,
    outputSchema: tagSchema,
  }),
  defineProviderAction(service, {
    name: "update_tag",
    operationType: "write",
    requiredScopes: ["tag:update"],
    description: "Update an n8n tag.",
    inputSchema: updateTagInputSchema,
    outputSchema: tagSchema,
  }),
  defineProviderAction(service, {
    name: "delete_tag",
    operationType: "destructive",
    requiredScopes: ["tag:delete"],
    description: "Delete an n8n tag.",
    inputSchema: tagIdInputSchema,
    outputSchema: tagSchema,
  }),
  defineProviderAction(service, {
    name: "get_workflow_tags",
    operationType: "read",
    requiredScopes: ["workflowTags:list"],
    providerPermissions: ["workflow:read"],
    description: "Get tags attached to an n8n workflow.",
    inputSchema: workflowTagsInputSchema,
    outputSchema: tagRelationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "update_workflow_tags",
    operationType: "destructive",
    requiredScopes: ["workflowTags:update"],
    providerPermissions: ["workflow:update"],
    description: "Replace tags attached to an n8n workflow.",
    inputSchema: updateWorkflowTagsInputSchema,
    outputSchema: tagRelationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_execution_tags",
    operationType: "read",
    requiredScopes: ["executionTags:list"],
    description: "Get annotation tags attached to an n8n execution.",
    inputSchema: executionTagsInputSchema,
    outputSchema: tagRelationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "update_execution_tags",
    operationType: "destructive",
    requiredScopes: ["executionTags:update"],
    description: "Replace annotation tags attached to an n8n execution.",
    inputSchema: updateExecutionTagsInputSchema,
    outputSchema: tagRelationOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_variables",
    operationType: "read",
    requiredScopes: ["variable:list"],
    description: "List n8n variables with optional filters and cursor pagination.",
    inputSchema: variableListInputSchema,
    outputSchema: variableListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_variable",
    operationType: "write",
    requiredScopes: ["variable:create"],
    description: "Create an n8n variable for workflow runtime configuration.",
    inputSchema: variableInputSchema,
    outputSchema: variableSchema,
  }),
  defineProviderAction(service, {
    name: "update_variable",
    operationType: "write",
    requiredScopes: ["variable:update"],
    description: "Update an n8n variable value.",
    inputSchema: updateVariableInputSchema,
    outputSchema: variableSchema,
  }),
  defineProviderAction(service, {
    name: "delete_variable",
    operationType: "destructive",
    requiredScopes: ["variable:delete"],
    description: "Delete an n8n variable.",
    inputSchema: variableIdInputSchema,
    outputSchema: s.requiredObject("The deleted n8n variable identifier.", { id: variableIdSchema }),
  }),
  defineProviderAction(service, {
    name: "list_data_tables",
    operationType: "read",
    requiredScopes: ["dataTable:list"],
    description: "List n8n data tables with optional filters and cursor pagination.",
    inputSchema: dataTableListInputSchema,
    outputSchema: dataTableListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_data_table",
    operationType: "write",
    requiredScopes: ["dataTable:create"],
    description: "Create an n8n data table with columns.",
    inputSchema: createDataTableInputSchema,
    outputSchema: dataTableSchema,
  }),
  defineProviderAction(service, {
    name: "get_data_table",
    operationType: "read",
    requiredScopes: ["dataTable:read"],
    description:
      "Retrieve one n8n data table by ID. Older IDs rejected by the detail route need dataTable:list for a filtered lookup.",
    inputSchema: dataTableIdInputSchema,
    outputSchema: dataTableSchema,
  }),
  defineProviderAction(service, {
    name: "get_data_table_dependencies",
    operationType: "read",
    requiredScopes: ["dataTable:read"],
    description: "List workflows using an n8n data table.",
    inputSchema: s.object(
      "A page of data table dependencies.",
      { dataTableId: dataTableIdSchema, ...pageFields },
      { required: ["dataTableId"] },
    ),
    outputSchema: dependencyListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "update_data_table",
    operationType: "write",
    requiredScopes: ["dataTable:update"],
    description: "Rename an n8n data table.",
    inputSchema: updateDataTableInputSchema,
    outputSchema: dataTableSchema,
  }),
  defineProviderAction(service, {
    name: "delete_data_table",
    operationType: "destructive",
    requiredScopes: ["dataTable:delete"],
    description: "Delete an n8n data table.",
    inputSchema: dataTableIdInputSchema,
    outputSchema: dataTableDeletedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_data_table_columns",
    operationType: "read",
    requiredScopes: ["dataTableColumn:read"],
    description:
      "List columns in an n8n data table. Older IDs rejected by the columns route need dataTable:list for a filtered lookup.",
    inputSchema: dataTableIdInputSchema,
    outputSchema: dataTableColumnListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_data_table_column",
    operationType: "write",
    requiredScopes: ["dataTableColumn:create"],
    description: "Add a column to an n8n data table.",
    inputSchema: createDataTableColumnInputSchema,
    outputSchema: dataTableColumnSchema,
  }),
  defineProviderAction(service, {
    name: "update_data_table_column",
    operationType: "write",
    requiredScopes: ["dataTableColumn:update"],
    description: "Rename or reorder an n8n data table column.",
    inputSchema: updateDataTableColumnInputSchema,
    outputSchema: dataTableColumnSchema,
  }),
  defineProviderAction(service, {
    name: "delete_data_table_column",
    operationType: "destructive",
    requiredScopes: ["dataTableColumn:delete"],
    description: "Delete a column from an n8n data table.",
    inputSchema: dataTableColumnIdInputSchema,
    outputSchema: dataTableColumnDeletedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_data_table_rows",
    operationType: "read",
    requiredScopes: ["dataTableRow:read"],
    description: "List rows in an n8n data table with filters, search, and sorting.",
    inputSchema: dataTableRowsListInputSchema,
    outputSchema: dataTableRowListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "insert_data_table_rows",
    operationType: "write",
    requiredScopes: ["dataTableRow:create"],
    description: "Insert rows into an n8n data table.",
    inputSchema: insertDataTableRowsInputSchema,
    outputSchema: dataTableInsertRowsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "update_data_table_rows",
    operationType: "write",
    requiredScopes: ["dataTableRow:update"],
    description: "Update rows in an n8n data table by filter.",
    inputSchema: updateDataTableRowsInputSchema,
    outputSchema: dataTableWriteRowsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "upsert_data_table_row",
    operationType: "write",
    requiredScopes: ["dataTableRow:upsert"],
    description: "Upsert one row in an n8n data table by filter.",
    inputSchema: upsertDataTableRowInputSchema,
    outputSchema: dataTableWriteRowsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "delete_data_table_rows",
    operationType: "destructive",
    requiredScopes: ["dataTableRow:delete"],
    description: "Delete rows matching a filter from an n8n data table, with optional preview and return data.",
    inputSchema: deleteDataTableRowsInputSchema,
    outputSchema: dataTableRowsDeletedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "clear_data_table_rows",
    operationType: "destructive",
    requiredScopes: ["dataTableRow:delete"],
    description: "Permanently delete all rows from an n8n data table while retaining its columns.",
    inputSchema: clearDataTableRowsInputSchema,
    outputSchema: dataTableRowsClearedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_test_runs",
    operationType: "read",
    requiredScopes: ["testRun:list"],
    description: "List Evaluation test runs for a workflow.",
    inputSchema: s.object(
      "Query parameters for listing Evaluation test runs.",
      { workflowId: workflowIdSchema, status: testRunStatusSchema, ...pageFields },
      { required: ["workflowId"], optional: ["status", "limit", "cursor"] },
    ),
    outputSchema: testRunListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_test_run",
    operationType: "write",
    requiredScopes: ["testRun:create"],
    description: "Start an Evaluation test run for a workflow configured with an Evaluation Trigger.",
    inputSchema: workflowIdInputSchema,
    outputSchema: testRunCreateOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_test_run",
    operationType: "read",
    requiredScopes: ["testRun:read"],
    description: "Retrieve one Evaluation test run and its aggregated result.",
    inputSchema: s.requiredObject("Input for reading an Evaluation test run.", {
      workflowId: workflowIdSchema,
      runId: idSchema,
    }),
    outputSchema: testRunSchema,
  }),
  defineProviderAction(service, {
    name: "list_test_cases",
    operationType: "read",
    requiredScopes: ["testRun:read"],
    description: "List per-case results for an Evaluation test run.",
    inputSchema: s.object(
      "Input for listing Evaluation test cases.",
      { workflowId: workflowIdSchema, runId: idSchema, ...pageFields },
      { required: ["workflowId", "runId"] },
    ),
    outputSchema: testRunCasesOutputSchema,
  }),
  defineProviderAction(service, {
    name: "cancel_test_run",
    operationType: "destructive",
    requiredScopes: ["testRun:cancel"],
    description: "Cancel a running Evaluation test run.",
    inputSchema: s.requiredObject("Input for cancelling an Evaluation test run.", {
      workflowId: workflowIdSchema,
      runId: idSchema,
    }),
    outputSchema: testRunCancelOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_projects",
    operationType: "read",
    requiredScopes: ["project:list"],
    description: "List n8n projects with cursor pagination.",
    inputSchema: paginationInputSchema,
    outputSchema: pageSchema("A page of projects.", projectSchema),
  }),
  defineProviderAction(service, {
    name: "create_project",
    operationType: "write",
    requiredScopes: ["project:create"],
    providerPermissions: ["project:create"],
    description: "Create an n8n team project.",
    inputSchema: projectWriteInputSchema,
    outputSchema: projectSchema,
  }),
  defineProviderAction(service, {
    name: "update_project",
    operationType: "write",
    requiredScopes: ["project:update"],
    description: "Rename an n8n project.",
    inputSchema: projectUpdateInputSchema,
    outputSchema: s.requiredObject("The renamed project.", { id: idSchema, name: projectNameSchema }),
  }),
  defineProviderAction(service, {
    name: "delete_project",
    operationType: "destructive",
    requiredScopes: ["project:delete"],
    description: "Delete an n8n project and its contents.",
    inputSchema: projectIdInputSchema,
    outputSchema: s.requiredObject("The deleted project.", { id: idSchema }),
  }),
  defineProviderAction(service, {
    name: "list_project_users",
    operationType: "read",
    requiredScopes: ["user:list"],
    providerPermissions: ["project:list"],
    description: "List project members and their roles with cursor pagination.",
    inputSchema: projectUsersInputSchema,
    outputSchema: pageSchema("A page of project members.", userSchema),
  }),
  defineProviderAction(service, {
    name: "list_folders",
    operationType: "read",
    requiredScopes: ["folder:list"],
    providerPermissions: ["folder:list"],
    description: "List folders in a project using filters, field selection, sorting and offset pagination.",
    inputSchema: folderListInputSchema,
    outputSchema: s.requiredObject("A page of folders.", {
      count: s.nonNegativeInteger("Total matching folders."),
      data: s.array("Matching folders.", folderSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "create_folder",
    operationType: "write",
    requiredScopes: ["folder:create"],
    providerPermissions: ["folder:create"],
    description: "Create a top-level or nested folder in an n8n project.",
    inputSchema: folderCreateInputSchema,
    outputSchema: folderSchema,
  }),
  defineProviderAction(service, {
    name: "get_folder",
    operationType: "read",
    requiredScopes: ["folder:read"],
    providerPermissions: ["folder:read"],
    description: "Read folder details and counts of contained workflows and subfolders.",
    inputSchema: folderIdInputSchema,
    outputSchema: folderSchema,
  }),
  defineProviderAction(service, {
    name: "update_folder",
    operationType: "write",
    requiredScopes: ["folder:update"],
    providerPermissions: ["folder:update"],
    description: "Rename a folder or move it to another parent within its project.",
    inputSchema: folderUpdateInputSchema,
    outputSchema: folderSchema,
  }),
  defineProviderAction(service, {
    name: "delete_folder",
    operationType: "destructive",
    requiredScopes: ["folder:delete"],
    providerPermissions: ["folder:delete"],
    description:
      "Delete a folder. Without transferToFolderId n8n archives its workflows at the project root and deletes child folders.",
    inputSchema: folderDeleteInputSchema,
    outputSchema: s.requiredObject("The deleted folder.", { id: idSchema }),
  }),
  defineProviderAction(service, {
    name: "list_users",
    operationType: "read",
    requiredScopes: ["user:list"],
    description: "List n8n users with optional project filter and role information.",
    inputSchema: userListInputSchema,
    outputSchema: pageSchema("A page of users.", userSchema),
  }),
  defineProviderAction(service, {
    name: "get_user",
    operationType: "read",
    requiredScopes: ["user:read"],
    description: "Look up an n8n user by ID or email, optionally including their role.",
    inputSchema: userIdInputSchema,
    outputSchema: userSchema,
  }),
  defineProviderAction(service, {
    name: "list_community_packages",
    operationType: "read",
    requiredScopes: ["communityPackage:list"],
    description: "List installed community node packages, their nodes and available updates.",
    inputSchema: s.object("No parameters.", {}),
    outputSchema: communityPackagesOutputSchema,
  }),
  defineProviderAction(service, {
    name: "generate_audit",
    operationType: "read",
    requiredScopes: ["securityAudit:generate"],
    description: "Generate a read-only security audit report for selected n8n categories.",
    inputSchema: auditInputSchema,
    outputSchema: auditOutputSchema,
  }),
  defineProviderAction(service, {
    name: "discover_capabilities",
    operationType: "read",
    description: "Discover API operations and optional request schemas visible to the current API key.",
    inputSchema: discoverInputSchema,
    outputSchema: discoverOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_insights_summary",
    operationType: "read",
    requiredScopes: ["insights:read"],
    description: "Retrieve n8n insights summary metrics for a time range and project.",
    inputSchema: insightsSummaryInputSchema,
    outputSchema: insightsSummaryOutputSchema,
  }),
];
