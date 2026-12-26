import type { AxiomOperation } from "./operation.ts";

import { s } from "../../core/json-schema.ts";
import {
  assignedLabels,
  assignLabelIds,
  excludeLabels,
  labelColorFields,
  labelFields,
  labelIdFilter,
  returns,
  returnsDeleted,
  returnsList,
} from "./operation.ts";

const limit = s.integer("How many entries to return at most. The default is 100.", { minimum: 1, maximum: 1000 });
const offset = s.nonNegativeInteger("How many entries to skip. The default is 0.");

const dashboardUid = s.nonEmptyString("UID of the dashboard, as list_dashboards returns it.");
const chartId = s.nonEmptyString("ID of the chart, which is unique in the dashboard.", { maxLength: 200 });
const sectionId = s.uuid("ID of the section, a UUID.");

const chart = s.looseRequiredObject(
  "A chart. The full schema lists the other fields that each type needs, such as text for a Note.",
  {
    id: chartId,
    type: s.stringEnum("Chart type.", [
      "TimeSeries",
      "Heatmap",
      "LogStream",
      "Pie",
      "Scatter",
      "Table",
      "TopK",
      "Statistic",
      "Gauge",
      "Note",
      "MonitorList",
      "SmartFilter",
      "Spacer",
      "Visualize",
    ]),
    name: s.nonEmptyString("Title of the chart. A Note has none.", { maxLength: 500 }),
    query: s.looseObject(
      "Query of the chart. Set either apl or mpl. Note, MonitorList, SmartFilter, and Spacer have no query.",
      {
        apl: s.nonEmptyString("APL query for logs, traces, or events.", { maxLength: 500_000 }),
        mpl: s.nonEmptyString("MPL query for metrics.", { maxLength: 500_000 }),
      },
    ),
    sectionId: s.describe(
      sectionId,
      "ID of the section that contains the chart. Without it, the chart is above the first section. A SmartFilter cannot have one.",
    ),
  },
  { optional: ["name", "query", "sectionId"] },
);

const dashboardDocument = s.looseRequiredObject(
  "The dashboard document. The full schema is https://axiom.co/docs/schemas/dashboard.json. Axiom refuses a top-level field that the schema does not have.",
  {
    name: s.nonEmptyString("Dashboard name.", { maxLength: 100 }),
    owner: s.string(
      "User ID of the owner, or X-AXIOM-EVERYONE to share the dashboard with the whole organization. An API token can only read shared dashboards.",
    ),
    description: s.string("Dashboard description.", { maxLength: 1000 }),
    charts: s.array("The charts.", chart, { maxItems: 200 }),
    layout: s.array(
      "Position and size of the charts on a grid of 12 columns. Every chart needs exactly one entry.",
      s.looseRequiredObject("Place of one chart.", {
        i: s.describe(chartId, "ID of the chart."),
        x: s.integer("Column where the chart starts.", { minimum: 0, maximum: 11 }),
        y: s.nullableNumber("Row where the chart starts.", { minimum: 0 }),
        w: s.integer("Width in columns.", { minimum: 1, maximum: 12 }),
        h: s.number("Height in rows.", { minimum: 0.5, maximum: 100 }),
      }),
      { maxItems: 200 },
    ),
    sections: s.array(
      "Sections that group charts, from top to bottom.",
      s.looseRequiredObject(
        "A section.",
        {
          id: sectionId,
          title: s.nonEmptyString("Section title.", { maxLength: 200 }),
          defaultCollapsed: s.boolean("Whether the section is closed when the dashboard opens."),
        },
        { optional: ["defaultCollapsed"] },
      ),
      { maxItems: 1000 },
    ),
    refreshTime: s.withEnum(s.integer("Seconds between two automatic refreshes. 0 turns them off."), [0, 15, 60, 300]),
    schemaVersion: s.withEnum(s.integer("Version of the document format."), [2]),
    timeWindowStart: s.nonEmptyString(
      "Start of the time range. It is relative, such as qr-now-1h, or Unix time in milliseconds as a string.",
      { maxLength: 100 },
    ),
    timeWindowEnd: s.nonEmptyString(
      "End of the time range. It is qr-now for a relative start, or Unix time in milliseconds as a string.",
      { maxLength: 100 },
    ),
    against: s.stringEnum(
      "How far back the period is that the charts compare with, such as -1d. Leave it out for no comparison, or when againstTimestamp is set.",
      ["-1h", "-3h", "-6h", "-12h", "-1d", "-3d", "-7d", "-1w", "-2w", "-3w", "-30d", "-60d", "-90d"],
    ),
    againstTimestamp: s.string(
      "Time that the charts compare with, in ISO 8601, relative such as now-1d, or as Unix time in milliseconds. Leave it out when against is set.",
      { maxLength: 100 },
    ),
    uid: s.stringPattern("^[A-Za-z0-9_-]{1,128}$", {
      description: "UID of the dashboard. Leave it out of a document that you copy to a new dashboard.",
    }),
  },
  { optional: ["description", "sections", "against", "againstTimestamp", "uid"] },
);

const dashboard = s.looseObject("A dashboard.", {
  uid: s.string("UID, which other actions take as dashboard_uid."),
  id: s.string("Dashboard ID. The actions use uid instead."),
  type: s.stringEnum(
    "A managed dashboard is a saved one. An integration dashboard is one that Axiom generates for a dataset, and nobody can change it.",
    ["managed", "integration"],
  ),
  dashboard: s.looseObject("The dashboard document, in the form that update_dashboard takes."),
  version: s.nullableInteger("Version of the last save. An integration dashboard has none."),
  createdAt: s.nullableString("Time of the creation in RFC 3339. An integration dashboard has none."),
  createdBy: s.nullableString("Who created the dashboard. An integration dashboard has none."),
  updatedAt: s.nullableString("Time of the last save in RFC 3339. An integration dashboard has none."),
  updatedBy: s.nullableString("Who saved the dashboard last. An integration dashboard has none."),
  updatedByAgent: s.boolean("Whether the last save came from the MCP server of Axiom."),
  ...assignedLabels,
});

const dashboardVersion = s.integer(
  "The version that get_dashboard returned. Axiom refuses the change when somebody saved the dashboard after that. Required unless overwrite is true.",
);
const overwriteDashboard = s.boolean(
  "Whether to save without the check of version, which can undo the change of somebody else. The default is false.",
);
const saveMessage = s.string("Short note about the change.");

const savedDashboard = returns(
  "result",
  s.looseObject("What Axiom saved.", {
    status: s.stringEnum("Whether the dashboard is new.", ["created", "updated"]),
    overwritten: s.boolean("Whether the save overwrote a dashboard."),
    dashboard,
  }),
);

const savedQueryId = s.nonEmptyString("ID of the saved query, as list_saved_queries returns it.");
const savedQueryFields = {
  name: s.nonEmptyString("Name of the saved query."),
  query: s.looseRequiredObject(
    "The query and its options.",
    {
      apl: s.nonEmptyString("The APL query."),
      startTime: s.string("Start of the time range, in RFC 3339 or relative such as now-1h."),
      endTime: s.string("End of the time range, in RFC 3339 or relative such as now."),
    },
    { optional: ["startTime", "endTime"] },
  ),
  dataset: s.string(
    "Dataset that the query is saved on. Without it, Axiom takes the dataset in the query that comes first in the alphabet.",
  ),
  metadata: s.record("Texts to store with the query, by name.", s.string()),
};
const savedQuery = s.looseObject("A saved query.", {
  id: s.string("ID of the saved query."),
  ...savedQueryFields,
  kind: s.string("Query language, which is apl."),
  who: s.string("User who saved the query."),
});
// Axiom requires kind, who, and metadata in the body, and replaces who with the caller.
const completeSavedQuery: AxiomOperation["prepare"] = (input) => ({ kind: "apl", who: "me", metadata: {}, ...input });

const virtualFieldId = s.nonEmptyString(
  "ID of the virtual field, as list_virtual_fields returns it. It is the dataset name and the field name, such as web-logs.is_error.",
);
const virtualFieldFields = {
  dataset: s.nonEmptyString("Dataset name."),
  name: s.nonEmptyString(
    "Name of the virtual field. The first and the last character must be a letter or a digit. Between them, the characters - and _ are allowed too.",
  ),
  expression: s.nonEmptyString("APL expression that computes the value, such as status >= 500."),
  description: s.string("Field description."),
  type: s.string("Field type, such as string or integer."),
  unit: s.string("Unit of the values, such as ms or decbytes."),
};
const virtualField = s.looseObject("A virtual field.", {
  id: s.string("ID of the virtual field."),
  ...virtualFieldFields,
});

const viewId = s.nonEmptyString("Name of the view.");
const viewFields = {
  aplQuery: s.nonEmptyString(
    "APL query that defines the view. It cannot read another view or use a wildcard for datasets, and all of its datasets must be in the same region.",
  ),
  description: s.string("View description."),
};
const view = s.looseObject("A view.", {
  name: s.string("Name of the view, which is also its ID."),
  ...viewFields,
  datasets: s.array("Datasets that the query reads.", s.string()),
  edgeDeployment: s.string("Region of the datasets."),
  edgeDeploymentUrl: s.string("URL of the edge deployment that holds the datasets."),
  sharedByOrg: s.string("ID of the organization that shares the view with this one."),
  sharedByOrgName: s.string("Name of the organization that shares the view with this one."),
});

const slugFormat = { maxLength: 255, pattern: "^[a-z0-9_-]+$" };
const correlationSlug = s.nonEmptyString("Current slug of the correlation group.", slugFormat);
const correlationGroupFields = {
  name: s.nonEmptyString("Display name of the correlation group.", { maxLength: 255 }),
  slug: s.nonEmptyString(
    "Slug of the correlation group, such as checkout. An update with a different slug renames the group.",
    slugFormat,
  ),
  logsDataset: s.nonEmptyString("Name of the logs dataset.", { maxLength: 80 }),
  tracesDataset: s.nonEmptyString("Name of the traces dataset.", { maxLength: 80 }),
  metricsDataset: s.nonEmptyString("Name of the metrics dataset.", { maxLength: 80 }),
};
const correlationGroup = s.looseObject("A correlation group.", {
  id: s.string("ID of the correlation group. The actions use slug instead."),
  ...correlationGroupFields,
  createdAt: s.string("Time of the creation in RFC 3339."),
  updatedAt: s.string("Time of the last change in RFC 3339."),
});

const labelId = s.stringPattern("^lbl_", { description: "Label ID, as list_labels returns it." });
const labelInput = {
  name: s.nonEmptyString("Label name. No other label may have it.", { maxLength: 128 }),
  description: s.nullableString("Label description.", { maxLength: 512 }),
  color: s.actionInput(labelColorFields, ["type", "name"], "Color of the label. The type is always palette."),
};
const countedLabelFields = {
  ...labelFields,
  resources_count: s.looseObject("How many resources carry the label.", {
    dashboards: s.integer("Number of dashboards."),
    datasets: s.integer("Number of datasets."),
    monitors: s.integer("Number of monitors."),
    notifiers: s.integer("Number of notifiers."),
    total: s.integer("Number of all resources."),
  }),
};
const label = s.looseObject("A label.", countedLabelFields);

const labelTargetFields = {
  type: s.stringEnum("Kind of the resource.", ["dashboard", "integration_dashboard", "dataset", "monitor", "notifier"]),
  id: s.string(
    "The uid of a dashboard or an integration dashboard, the name of a dataset, or the ID of a monitor or a notifier.",
  ),
  dataset: s.string("Dataset name of an integration dashboard that has a templateId."),
  templateId: s.string(
    "Template key, such as k8s.stats, of an integration dashboard that the Axiom console generates. It has no spaces.",
    { maxLength: 128 },
  ),
};
const labelTarget = s.requireExactlyOneProperty(
  s.object("The resource. Set type and id, or type, templateId, and dataset.", labelTargetFields, {
    required: ["type"],
    dependentRequired: { templateId: ["dataset"], dataset: ["templateId"] },
  }),
  ["id", "templateId"],
);
const labelAssignment = s.looseObject("The labels of one resource.", {
  target: s.looseObject("The resource.", labelTargetFields),
  labelIds: s.array("IDs of the assigned labels, in no fixed order.", s.string()),
});

export const libraryOperations: readonly AxiomOperation[] = [
  {
    name: "list_dashboards",
    operationType: "read",
    description:
      "List the dashboards, sorted by name. Each entry holds the complete document, so a small limit keeps the answer short. An API token sees only dashboards that are shared with the organization or a group.",
    capability: "dashboards|read",
    path: "/v2/dashboards",
    inputSchema: s.actionInput({ limit, offset, exclude: excludeLabels, labelIds: labelIdFilter }),
    ...returnsList("dashboards", "The dashboards.", dashboard),
  },
  {
    name: "get_dashboard",
    operationType: "read",
    description:
      "Get a dashboard with its document and its version. Read it before you call update_dashboard or update_dashboard_chart. An API token sees only dashboards that are shared with the organization or a group.",
    capability: "dashboards|read",
    path: "/v2/dashboards/uid/{dashboard_uid}",
    inputSchema: s.actionInput({ dashboard_uid: dashboardUid, exclude: excludeLabels }, ["dashboard_uid"]),
    ...returns("dashboard", dashboard),
  },
  {
    name: "create_dashboard",
    operationType: "write",
    description:
      "Create a dashboard. Read an existing dashboard with get_dashboard first, because its document shows what each chart type needs. Axiom refuses a uid that another dashboard has.",
    capability: "dashboards|create",
    method: "POST",
    path: "/v2/dashboards",
    inputSchema: s.actionInput(
      {
        dashboard: dashboardDocument,
        uid: s.nonEmptyString(
          "UID for the new dashboard, with letters, digits, underscores, and hyphens. Axiom generates one when you leave it out.",
        ),
        labelIds: assignLabelIds,
        message: saveMessage,
      },
      ["dashboard"],
    ),
    ...savedDashboard,
  },
  {
    name: "update_dashboard",
    operationType: "destructive",
    description:
      "Replace the document of a dashboard. What the new document leaves out is lost, so change the document that get_dashboard returned and send all of it, together with its version. Axiom then refuses the update when somebody else saved the dashboard in the meantime. When no dashboard has the UID, Axiom creates one. An integration dashboard cannot be changed. Use update_dashboard_chart to change one chart.",
    capability: "dashboards|update",
    method: "PUT",
    path: "/v2/dashboards/uid/{dashboard_uid}",
    inputSchema: s.actionInput(
      {
        dashboard_uid: dashboardUid,
        dashboard: dashboardDocument,
        version: dashboardVersion,
        overwrite: overwriteDashboard,
        labelIds: assignLabelIds,
        message: saveMessage,
      },
      ["dashboard_uid", "dashboard"],
    ),
    ...savedDashboard,
  },
  {
    name: "update_dashboard_chart",
    operationType: "write",
    description:
      "Change some fields of one chart in a dashboard. The other fields and the other charts stay. Send the version that get_dashboard returned. Axiom then refuses the change when somebody else saved the dashboard in the meantime. An integration dashboard cannot be changed. Use update_dashboard to add, remove, or move a chart.",
    capability: "dashboards|update",
    method: "PATCH",
    path: "/v2/dashboards/uid/{dashboard_uid}/charts/{chart_id}",
    inputSchema: s.actionInput(
      {
        dashboard_uid: dashboardUid,
        chart_id: s.nonEmptyString("ID of the chart, as the document from get_dashboard lists it."),
        chart: s.unknownObject(
          'The fields to change, as a JSON merge patch, such as {"name":"Errors","query":{"apl":"[\'web-logs\'] | count"}}. A null removes a field, and a list replaces the whole old list. Leave id out, because it cannot change.',
        ),
        version: dashboardVersion,
        overwrite: overwriteDashboard,
        message: saveMessage,
      },
      ["dashboard_uid", "chart_id", "chart"],
    ),
    ...savedDashboard,
  },
  {
    name: "delete_dashboard",
    operationType: "destructive",
    description: "Delete a dashboard for good. An integration dashboard cannot be deleted.",
    capability: "dashboards|delete",
    method: "DELETE",
    path: "/v2/dashboards/uid/{dashboard_uid}",
    inputSchema: s.actionInput({ dashboard_uid: dashboardUid }, ["dashboard_uid"]),
    ...returnsDeleted,
  },

  {
    name: "list_saved_queries",
    operationType: "read",
    description:
      "List saved APL queries in the order of their names. A query is left out when the token may not read its dataset. The API of Axiom calls them starred queries.",
    capability: "starredQueries|read",
    path: "/v2/apl-starred-queries",
    inputSchema: s.actionInput({
      limit,
      offset,
      dataset: s.nonEmptyString("Return only queries that are saved on this dataset."),
      who: s.nonEmptyString(
        "Whose queries to return: all for everybody, team for the other users of the organization, or your own user ID for yours. Axiom refuses any other value. A personal access token must set it.",
      ),
      qs: s.nonEmptyString("Return only queries with this text in the name. Upper and lower case are the same."),
    }),
    ...returnsList("savedQueries", "The saved queries.", savedQuery),
  },
  {
    name: "get_saved_query",
    operationType: "read",
    description: "Get a saved query. To run it, send its APL text and time range to run_apl_query.",
    capability: "starredQueries|read",
    path: "/v2/apl-starred-queries/{saved_query_id}",
    inputSchema: s.actionInput({ saved_query_id: savedQueryId }, ["saved_query_id"]),
    ...returns("savedQuery", savedQuery),
  },
  {
    name: "create_saved_query",
    operationType: "write",
    description: "Save an APL query under a name. It belongs to the user of the token.",
    capability: "starredQueries|create",
    method: "POST",
    path: "/v2/apl-starred-queries",
    prepare: completeSavedQuery,
    inputSchema: s.actionInput(savedQueryFields, ["name", "query"]),
    ...returns("savedQuery", savedQuery),
  },
  {
    name: "update_saved_query",
    operationType: "destructive",
    description:
      "Replace the name, the query, the dataset, and the metadata of a saved query. Query options and metadata that you leave out are cleared. A personal access token can only change queries of its own user.",
    capability: "starredQueries|update",
    method: "PUT",
    path: "/v2/apl-starred-queries/{saved_query_id}",
    prepare: completeSavedQuery,
    inputSchema: s.actionInput({ saved_query_id: savedQueryId, ...savedQueryFields }, [
      "saved_query_id",
      "name",
      "query",
    ]),
    ...returns("savedQuery", savedQuery),
  },
  {
    name: "delete_saved_query",
    operationType: "destructive",
    description: "Delete a saved query. A personal access token can only delete queries of its own user.",
    capability: "starredQueries|delete",
    method: "DELETE",
    path: "/v2/apl-starred-queries/{saved_query_id}",
    inputSchema: s.actionInput({ saved_query_id: savedQueryId }, ["saved_query_id"]),
    ...returnsDeleted,
  },

  {
    name: "list_virtual_fields",
    operationType: "read",
    description:
      "List the virtual fields of a dataset, sorted by the time of their creation. A virtual field is an APL expression that queries can use like a stored field.",
    capability: "virtualFields|read",
    path: "/v2/vfields",
    inputSchema: s.actionInput({ dataset: virtualFieldFields.dataset }, ["dataset"]),
    ...returnsList("virtualFields", "The virtual fields.", virtualField),
  },
  {
    name: "get_virtual_field",
    operationType: "read",
    description: "Get the expression, type, unit, and description of a virtual field.",
    capability: "virtualFields|read",
    path: "/v2/vfields/{virtual_field_id}",
    inputSchema: s.actionInput({ virtual_field_id: virtualFieldId }, ["virtual_field_id"]),
    ...returns("virtualField", virtualField),
  },
  {
    name: "create_virtual_field",
    operationType: "write",
    description:
      "Add a virtual field to a dataset. Queries can then use its name instead of the expression. Axiom refuses a name that another virtual field of the dataset has, and an expression that is not valid APL.",
    capability: "virtualFields|create",
    method: "POST",
    path: "/v2/vfields",
    inputSchema: s.actionInput(virtualFieldFields, ["dataset", "name", "expression"]),
    ...returns("virtualField", virtualField),
  },
  {
    name: "update_virtual_field",
    operationType: "destructive",
    description:
      "Replace a virtual field. A description, type, or unit that you leave out is cleared. A new name or dataset does not give the field a new ID, so keep using the old ID.",
    capability: "virtualFields|update",
    method: "PUT",
    path: "/v2/vfields/{virtual_field_id}",
    inputSchema: s.actionInput({ virtual_field_id: virtualFieldId, ...virtualFieldFields }, [
      "virtual_field_id",
      "dataset",
      "name",
      "expression",
    ]),
    ...returns("virtualField", virtualField),
  },
  {
    name: "delete_virtual_field",
    operationType: "destructive",
    description: "Delete a virtual field. The events stay, but a query that uses the field no longer finds it.",
    capability: "virtualFields|delete",
    method: "DELETE",
    path: "/v2/vfields/{virtual_field_id}",
    inputSchema: s.actionInput({ virtual_field_id: virtualFieldId }, ["virtual_field_id"]),
    ...returnsDeleted,
  },

  {
    name: "list_views",
    operationType: "read",
    description:
      "List the views, also those that another organization shares with this one. A view stores an APL query under a name, and other queries use that name in the place of a dataset.",
    capability: "views|read",
    path: "/v2/views",
    inputSchema: s.actionInput({}),
    ...returnsList("views", "The views.", view),
  },
  {
    name: "get_view",
    operationType: "read",
    description: "Get a view with its APL query. The token must be able to query the datasets of the view.",
    capability: "views|read",
    path: "/v2/views/{view_id}",
    inputSchema: s.actionInput({ view_id: viewId }, ["view_id"]),
    ...returns("view", view),
  },
  {
    name: "create_view",
    operationType: "write",
    description:
      "Store an APL query as a view. Other queries then use the name of the view in the place of a dataset. The token must be able to query the datasets of the view. The name cannot change later.",
    capability: "views|create",
    method: "POST",
    path: "/v2/views",
    inputSchema: s.actionInput(
      {
        name: s.nonEmptyString(
          "Name of the view. The first and the last character must be a letter or a digit. Between them, the characters -, _, and . are allowed too. No dataset or other view may have the name, and Axiom reserves some names, such as axiom-audit.",
          { maxLength: 80 },
        ),
        ...viewFields,
      },
      ["name", "aplQuery"],
    ),
    ...returns("view", view),
  },
  {
    name: "update_view",
    operationType: "destructive",
    description:
      "Replace the APL query and the description of a view. A description that you leave out is cleared. The token must be able to query the old and the new datasets of the view.",
    capability: "views|update",
    method: "PUT",
    path: "/v2/views/{view_id}",
    // Axiom requires name in the body and ignores it.
    prepare: (input) => ({ ...input, name: input.view_id }),
    inputSchema: s.actionInput({ view_id: viewId, ...viewFields }, ["view_id", "aplQuery"]),
    ...returns("view", view),
  },
  {
    name: "delete_view",
    operationType: "destructive",
    description:
      "Delete a view. The datasets stay, but a query that reads the view fails afterwards. The token must be able to query the datasets of the view.",
    capability: "views|delete",
    method: "DELETE",
    path: "/v2/views/{view_id}",
    inputSchema: s.actionInput({ view_id: viewId }, ["view_id"]),
    ...returnsDeleted,
  },

  {
    name: "list_correlation_groups",
    operationType: "read",
    description:
      "List the correlation groups, sorted by name. A correlation group tells Axiom which logs, traces, and metrics datasets belong together.",
    capability: "datasets|read",
    path: "/v2/correlations",
    inputSchema: s.actionInput({}),
    ...returnsList("correlationGroups", "The correlation groups.", correlationGroup),
  },
  {
    name: "get_correlation_group",
    operationType: "read",
    description: "Get the name and the datasets of a correlation group.",
    capability: "datasets|read",
    path: "/v2/correlations/{correlation_slug}",
    inputSchema: s.actionInput({ correlation_slug: correlationSlug }, ["correlation_slug"]),
    ...returns("correlationGroup", correlationGroup),
  },
  {
    name: "create_correlation_group",
    operationType: "write",
    description:
      "Create a correlation group, which tells Axiom which logs, traces, and metrics datasets belong together. Set at least one dataset. Axiom refuses a slug or a dataset that another group has.",
    capability: "datasets|create",
    method: "POST",
    path: "/v2/correlations",
    inputSchema: s.requireAnyProperty(s.actionInput(correlationGroupFields, ["name", "slug"]), [
      "logsDataset",
      "tracesDataset",
      "metricsDataset",
    ]),
    ...returns("correlationGroup", correlationGroup),
  },
  {
    name: "update_correlation_group",
    operationType: "destructive",
    description:
      "Replace a correlation group. Set at least one dataset. A dataset that you leave out is removed from the group. Axiom refuses a slug or a dataset that another group has.",
    capability: "datasets|update",
    method: "PUT",
    path: "/v2/correlations/{correlation_slug}",
    inputSchema: s.requireAnyProperty(
      s.actionInput({ correlation_slug: correlationSlug, ...correlationGroupFields }, [
        "correlation_slug",
        "name",
        "slug",
      ]),
      ["logsDataset", "tracesDataset", "metricsDataset"],
    ),
    ...returns("correlationGroup", correlationGroup),
  },
  {
    name: "delete_correlation_group",
    operationType: "destructive",
    description: "Delete a correlation group. The datasets stay, and a new group can use them and the slug.",
    capability: "datasets|delete",
    method: "DELETE",
    path: "/v2/correlations/{correlation_slug}",
    inputSchema: s.actionInput({ correlation_slug: correlationSlug }, ["correlation_slug"]),
    ...returnsDeleted,
  },

  {
    name: "list_labels",
    operationType: "read",
    description:
      "List the labels of the organization and how many resources carry each one. Dashboards, datasets, monitors, and notifiers can carry labels.",
    capability: "labels|read",
    path: "/v2/labels",
    inputSchema: s.actionInput({ name: s.nonEmptyString("Return only labels that match this name.") }),
    ...returnsList("labels", "The labels.", label),
  },
  {
    name: "get_label",
    operationType: "read",
    description: "Get a label with the list of resources that carry it.",
    capability: "labels|read",
    path: "/v2/labels/{label_id}",
    inputSchema: s.actionInput({ label_id: labelId }, ["label_id"]),
    ...returns(
      "label",
      s.looseObject("The label.", {
        ...countedLabelFields,
        assigned_resources: s.array(
          "The resources that carry the label.",
          s.looseObject("A resource.", labelTargetFields),
        ),
      }),
    ),
  },
  {
    name: "create_label",
    operationType: "write",
    description: "Create a label. Use assign_labels to put it on a resource.",
    capability: "labels|create",
    method: "POST",
    path: "/v2/labels",
    inputSchema: s.actionInput(labelInput, ["name"]),
    ...returns("label", label),
  },
  {
    name: "update_label",
    operationType: "destructive",
    description:
      "Change the name, the description, and the color of a label on every resource that carries it. Send all three, because Axiom does not say whether it keeps a description or a color that you leave out.",
    capability: "labels|update",
    method: "PUT",
    path: "/v2/labels/{label_id}",
    inputSchema: s.actionInput({ label_id: labelId, ...labelInput }, ["label_id", "name"]),
    ...returns("label", label),
  },
  {
    name: "delete_label",
    operationType: "destructive",
    description: "Delete a label and remove it from every resource that carries it. The resources stay.",
    capability: "labels|delete",
    method: "DELETE",
    path: "/v2/labels/{label_id}",
    inputSchema: s.actionInput({ label_id: labelId }, ["label_id"]),
    ...returnsDeleted,
  },
  {
    name: "assign_labels",
    operationType: "destructive",
    description:
      "Replace all labels of one dashboard, dataset, monitor, or notifier. A label that is not in the list is removed from it, so read the current ones with get_label_assignments first. Axiom skips a label ID that does not exist, so compare labelIds in the answer. The token needs the update capability of the resource, such as monitors|update, and none for labels.",
    method: "PUT",
    path: "/v2/labels/assignments",
    inputSchema: s.actionInput(
      {
        labelIds: s.stringArray(
          "IDs of all labels that the resource should have, as list_labels returns them. An empty list removes all labels.",
          { maxItems: 500, uniqueItems: true },
        ),
        target: labelTarget,
      },
      ["labelIds", "target"],
    ),
    ...returns("assignment", labelAssignment),
  },
  {
    name: "get_label_assignments",
    operationType: "read",
    description:
      "Get the label IDs of several dashboards, datasets, monitors, or notifiers. An empty list can also mean that the resource does not exist or that the token may not read it.",
    method: "POST",
    path: "/v2/labels/assignments",
    inputSchema: s.actionInput(
      { targets: s.array("The resources.", labelTarget, { minItems: 1, maxItems: 500, uniqueItems: true }) },
      ["targets"],
    ),
    ...returnsList("assignments", "The labels of each resource, in the order of targets.", labelAssignment),
  },
];
