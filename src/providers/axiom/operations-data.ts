import type { JsonSchema } from "../../core/types.ts";
import type { AxiomOperation } from "./operation.ts";

import { looseArray, optionalRecord, recordOrEmpty } from "../../core/cast.ts";
import { s } from "../../core/json-schema.ts";
import { assignLabelIds, datasetId, returns, returnsDeleted, returnsList } from "./operation.ts";

const dataset = s.looseObject("An Axiom dataset resource.", {
  canWrite: s.boolean("Whether the dataset can accept writes with the current token."),
  created: s.string("The RFC3339-formatted time when the dataset was created."),
  description: s.string("The dataset description."),
  edgeDeployment: s.string("The edge deployment assigned to the dataset."),
  id: s.string("The Axiom dataset ID."),
  kind: s.string("The Axiom dataset kind."),
  mapFields: s.nullable(s.stringArray("Map fields configured on the dataset. Null when it has none.")),
  name: s.string("The unique Axiom dataset name."),
  retentionDays: s.integer("The number of days Axiom retains data in the dataset."),
  sharedByOrg: s.string("The organization ID that shared this dataset when applicable."),
  updatedAt: s.string("The RFC3339-formatted time when the dataset was last updated."),
  useRetentionPeriod: s.boolean("Whether the dataset uses a retention period."),
  who: s.string("The display name of the dataset creator."),
});

const queryStatus = s.looseObject("The Axiom query execution status.", {
  blocksCached: s.integer("The number of blocks served from cache."),
  blocksExamined: s.integer("The number of blocks examined by the query."),
  blocksMatched: s.integer("The number of blocks matched by the query."),
  cacheStatus: s.integer("The Axiom cache status code for the query."),
  elapsedTime: s.integer("The query elapsed time in nanoseconds."),
  isPartial: s.boolean("Whether Axiom returned a partial query result."),
  maxBlockTime: s.string("The latest block time scanned by the query."),
  maxCursor: s.string("The maximum cursor returned by the query."),
  minBlockTime: s.string("The earliest block time scanned by the query."),
  minCursor: s.string("The minimum cursor returned by the query."),
  numGroups: s.integer("The number of groups produced by the query."),
  rowsExamined: s.integer("The number of rows examined by the query."),
  rowsMatched: s.integer("The number of rows matched by the query."),
});

const aplQueryFields = {
  apl: s.nonEmptyString("The APL query, such as ['web-logs'] | where status >= 500 | limit 100."),
  cursor: s.nonEmptyString(
    "Cursor for the next page. Use status.minCursor of the last answer when the query sorts by _time desc, or status.maxCursor when it sorts by _time asc. Keep the query and the time range the same.",
  ),
  endTime: s.nonEmptyString("End of the time range, in RFC 3339 or relative such as now."),
  includeCursor: s.boolean("Whether the next page repeats the event at cursor. The default is false."),
  queryOptions: s.looseObject("Axiom query options passed through to the APL API."),
  startTime: s.nonEmptyString("Start of the time range, in RFC 3339 or relative such as now-1h."),
  variables: s.record("Variables inserted into the APL query.", s.looseObject("One Axiom query variable value.")),
};

const mplQueryFields = {
  mpl: s.nonEmptyString(
    "The MPL query, such as `my-metrics`:`http.server.duration` | align to 5m using avg. Read get_mpl_reference for the language.",
  ),
  startTime: aplQueryFields.startTime,
  endTime: aplQueryFields.endTime,
  params: s.record(
    'Values for the parameters that the query declares with param. Add param__ before the name of a parameter, and write its value as an MPL literal in a string, such as {"param__ds": "`my-metrics`", "param__host": "\\"web-1\\"", "param__window": "5m"}.',
    s.string(),
  ),
};

/**
 * The query from its dataset on, or the value of the parameter that is the dataset. Texts and comments are left out,
 * and so are the directives and declarations before the dataset, because all of them can hold other names.
 */
const mplDatasetSource = ({ mpl, params }: Record<string, unknown>): string => {
  const source = String(mpl)
    .replace(/"(?:\\[^]|[^"\\])*"?|\/\/.*/g, "")
    .replace(/^(?:[\s(]|(?:set|param)\b[^;]*;)+/, "");
  const parameter = /^\$([\p{L}\p{N}_]+)/u.exec(source)?.[1];
  return parameter ? String(recordOrEmpty(params)[`param__${parameter}`] ?? "") : source;
};

const metricsTimeRange = {
  start: s.dateTime("Start of the time range in RFC 3339, such as 2026-12-01T00:00:00Z."),
  end: s.dateTime("End of the time range in RFC 3339."),
};

const metric = s.nonEmptyString("Metric name, as list_metrics returns it.");
const tag = s.nonEmptyString("Tag name, such as service.name.");
const tagValue = s.unknown("A tag value. It is a string, a number, or a boolean.");

const field = s.looseObject("A field in the schema of a dataset.", {
  name: s.string("Field name."),
  type: s.string("Field type, such as string or integer."),
  unit: s.string("Unit of the values."),
  description: s.string("Field description."),
  hidden: s.boolean("Whether Axiom hides the field in its console."),
});
const fieldId = s.nonEmptyString("Field name, such as status or geo.city.");

const fieldDeletionJob = s.looseObject("The job that deletes the fields.", {
  jobId: s.string("Job ID."),
  fields: s.array("Names of the fields that the job deletes.", s.string()),
});
const datasetJob = s.looseObject("The job that does the work. It can take hours.", { jobID: s.string("Job ID.") });

const mapFieldNames = returnsList("mapFields", "Names of the map fields.", s.string());

const datasetInput = (properties: Record<string, JsonSchema> = {}, required: string[] = []): JsonSchema =>
  s.actionInput({ dataset_id: datasetId, ...properties }, ["dataset_id", ...required]);

const namedDataset = ({ dataset_id }: Record<string, unknown>) => String(dataset_id);

export const dataOperations: readonly AxiomOperation[] = [
  {
    name: "run_apl_query",
    operationType: "read",
    description:
      "Run a query in the Axiom Processing Language (APL) on logs, traces, or events. The query runs in the region of the first dataset that it names, so one query cannot join datasets of two regions. A wildcard, as in union web*, finds only datasets in the default region of the organization. A query that names no dataset, such as one on a wildcard or a view, needs a connection with an edge deployment, unless the organization's own datasets are all in one region. Without limit or take, Axiom returns up to 1,000 rows.",
    capability: "query|read",
    method: "POST",
    path: "/v1/query/_apl",
    datasetIn: ({ apl }) => String(apl),
    prepare: (input) => ({ format: "tabular", ...input }),
    query: ["format", "nocache"],
    inputSchema: s.object(
      "The input payload for running an Axiom APL query.",
      {
        apl: aplQueryFields.apl,
        format: s.stringEnum("The Axiom query result format.", ["legacy", "tabular"]),
        nocache: s.boolean("Whether Axiom should bypass cached query results."),
        cursor: aplQueryFields.cursor,
        endTime: aplQueryFields.endTime,
        includeCursor: aplQueryFields.includeCursor,
        queryOptions: aplQueryFields.queryOptions,
        startTime: aplQueryFields.startTime,
        variables: aplQueryFields.variables,
      },
      {
        optional: ["format", "nocache", "cursor", "endTime", "includeCursor", "queryOptions", "startTime", "variables"],
      },
    ),
    outputSchema: s.object("The response returned when running an Axiom APL query.", {
      result: s.looseObject("The raw Axiom query result."),
      datasetNames: s.stringArray("The dataset names included in the query result."),
      format: s.string("The Axiom query result format."),
      status: queryStatus,
    }),
    result: "result",
    repeats: ["datasetNames", "format", "status"],
  },
  {
    name: "run_mpl_query",
    operationType: "read",
    description:
      "Run a query in the Metrics Processing Language (MPL) on a metrics dataset, which has the kind otel:metrics:v1. Find the names with list_metrics and list_metric_tags first.",
    capability: "query|read",
    method: "POST",
    path: "/v1/query/_mpl",
    datasetIn: mplDatasetSource,
    prepare: (input) => ({ ...input, format: "metrics-v2" }),
    query: ["format"],
    inputSchema: s.actionInput(mplQueryFields, ["mpl", "startTime", "endTime"]),
    ...returns(
      "result",
      s.looseObject("The query result.", {
        series: s.array(
          "One entry for each metric and combination of tags.",
          s.looseObject({
            metric: s.string("Metric name."),
            tags: s.unknownObject("Tags of the series."),
            start: s.integer("Time of the first value in Unix seconds."),
            resolution: s.integer("Seconds between two values."),
            data: s.array("Values in time order. A null means that the interval has no data.", s.unknown("A number.")),
            summary: s.nullableNumber("One value for the whole series."),
          }),
        ),
        metadata: s.unknownObject("Facts about the query run."),
      }),
    ),
  },
  {
    name: "run_query_batch",
    operationType: "read",
    description:
      "Run several APL and MPL queries in one request. All queries must read datasets of the same region. A query that fails gives an error event and does not stop the others.",
    capability: "query|read",
    method: "POST",
    path: "/v1/query/batch",
    datasetIn: ({ queries }) =>
      looseArray(queries)
        .map(recordOrEmpty)
        .map(
          ({ aplRequest, mplRequest }) =>
            optionalRecord(aplRequest)?.apl ?? mplDatasetSource(recordOrEmpty(mplRequest)),
        )
        .join("\n"),
    query: ["maxConcurrency", "nocache"],
    body: "queries",
    inputSchema: s.actionInput(
      {
        queries: s.array(
          "The queries.",
          s.requireExactlyOneProperty(
            s.actionInput(
              {
                queryId: s.nonEmptyString("Name for the query that is unique in the batch. The events repeat it."),
                aplRequest: s.actionInput(aplQueryFields, ["apl"], "An APL query."),
                mplRequest: s.actionInput(mplQueryFields, ["mpl", "startTime", "endTime"], "An MPL query."),
              },
              ["queryId"],
              "One query. Set either aplRequest or mplRequest.",
            ),
            ["aplRequest", "mplRequest"],
          ),
          { minItems: 1 },
        ),
        maxConcurrency: s.integer("How many queries run at the same time. The default is 10.", {
          minimum: 1,
          maximum: 20,
        }),
        nocache: s.boolean("Whether Axiom should bypass cached query results."),
      },
      ["queries"],
    ),
    accept: "text/event-stream",
    parse: readServerSentEvents,
    ...returnsList(
      "events",
      "One event for each query, in the order in which the queries finished.",
      s.looseObject("The event with every field that Axiom sent, such as the query that it belongs to.", {
        event: s.string("Event name, which is result, or error for a failed query."),
        data: s.unknown("The result, in the form that run_apl_query or run_mpl_query returns."),
      }),
    ),
  },
  {
    name: "get_mpl_reference",
    operationType: "read",
    description:
      "Get the reference of the Metrics Processing Language (MPL) as Markdown, about 37 KB. Read it before you write a query for run_mpl_query.",
    method: "OPTIONS",
    path: "/v1/query/_mpl",
    inputSchema: s.actionInput({}),
    accept: "text/markdown",
    parse: (text) => text,
    ...returns("reference", s.string("The reference in Markdown.")),
  },
  {
    name: "list_metrics",
    operationType: "read",
    description: "List the metrics of a metrics dataset that have data in a time range, with their type and unit.",
    capability: "query|read",
    path: "/v1/query/metrics/info/datasets/{dataset_id}/metrics",
    datasetIn: namedDataset,
    inputSchema: s.actionInput({ dataset_id: datasetId, ...metricsTimeRange }, ["dataset_id", "start", "end"]),
    accept: "application/vnd.metrics-info.v2+json, application/json",
    ...returns(
      "metrics",
      s.record(
        "The metrics by name.",
        s.looseObject("A metric.", {
          type: s.string("Metric type, such as Gauge or Histogram."),
          temporality: s.nullableString("How the values add up, such as Cumulative."),
          unit: s.nullableString("Unit of the values. It is empty or null when the metric defines none."),
        }),
      ),
    ),
    empty: {},
  },
  {
    name: "find_metrics",
    operationType: "read",
    description:
      "Find the metrics of a metrics dataset that have a tag with a given value, such as the name of a service.",
    capability: "query|read",
    method: "POST",
    path: "/v1/query/metrics/info/datasets/{dataset_id}/metrics",
    datasetIn: namedDataset,
    query: ["start", "end", "search-ingest"],
    inputSchema: s.actionInput(
      {
        "dataset_id": datasetId,
        "value": s.anyOf("Tag value to look for. Only a value of the same type matches.", [
          s.string(),
          s.number(),
          s.boolean(),
        ]),
        ...metricsTimeRange,
        "search-ingest": s.boolean("Whether to search the newest data too, which Axiom has not stored for good yet."),
      },
      ["dataset_id", "value", "start", "end"],
    ),
    ...returns(
      "metrics",
      s.record("The metrics by name, each with the names of the tags that have the value.", s.array(s.string())),
    ),
    empty: {},
  },
  {
    name: "list_metric_tags",
    operationType: "read",
    description: "List the tags of one metric that have data in a time range.",
    capability: "query|read",
    path: "/v1/query/metrics/info/datasets/{dataset_id}/metrics/{metric}/tags",
    datasetIn: namedDataset,
    inputSchema: s.actionInput({ dataset_id: datasetId, metric, ...metricsTimeRange }, [
      "dataset_id",
      "metric",
      "start",
      "end",
    ]),
    ...returnsList("tags", "Tag names.", s.string()),
  },
  {
    name: "list_metric_tag_values",
    operationType: "read",
    description: "List the values that a tag of one metric has in a time range.",
    capability: "query|read",
    path: "/v1/query/metrics/info/datasets/{dataset_id}/metrics/{metric}/tags/{tag}/values",
    datasetIn: namedDataset,
    inputSchema: s.actionInput({ dataset_id: datasetId, metric, tag, ...metricsTimeRange }, [
      "dataset_id",
      "metric",
      "tag",
      "start",
      "end",
    ]),
    ...returnsList("values", "The values.", tagValue),
  },
  {
    name: "list_dataset_metric_tags",
    operationType: "read",
    description: "List the tags that the metrics of a metrics dataset have in a time range.",
    capability: "query|read",
    path: "/v1/query/metrics/info/datasets/{dataset_id}/tags",
    datasetIn: namedDataset,
    inputSchema: s.actionInput({ dataset_id: datasetId, ...metricsTimeRange }, ["dataset_id", "start", "end"]),
    ...returnsList("tags", "Tag names.", s.string()),
  },
  {
    name: "list_dataset_metric_tag_values",
    operationType: "read",
    description: "List the values that a tag has across all metrics of a metrics dataset in a time range.",
    capability: "query|read",
    path: "/v1/query/metrics/info/datasets/{dataset_id}/tags/{tag}/values",
    datasetIn: namedDataset,
    inputSchema: s.actionInput({ dataset_id: datasetId, tag, ...metricsTimeRange }, [
      "dataset_id",
      "tag",
      "start",
      "end",
    ]),
    ...returnsList("values", "The values.", tagValue),
  },
  {
    name: "ingest_events",
    operationType: "write",
    description:
      "Add events to an events or logs dataset. Needs a connection with an API token, because Axiom accepts no personal access token here. Axiom refuses an event with a time before 1970 or more than 24 hours in the future. It keeps the good events when others fail, so check failed and failures in the result. Check messages too: in a dataset that has reached its limit of fields, Axiom stores the event but drops its new fields for good. Added events cannot be removed one by one.",
    capability: "ingest|create",
    method: "POST",
    path: "/v1/ingest/{dataset_id}",
    datasetIn: namedDataset,
    query: ["timestamp-field", "timestamp-format"],
    body: "events",
    inputSchema: s.actionInput(
      {
        "dataset_id": datasetId,
        "events": s.array(
          "The events. The field _time is the time of the event in RFC 3339. Axiom uses the time of the request without it.",
          s.looseObject("One event, as an object of fields."),
          { minItems: 1, maxItems: 10_000 },
        ),
        "timestamp-field": s.nonEmptyString("Field that holds the time of the event when it is not _time."),
        "timestamp-format": s.nonEmptyString(
          "Layout of the time in timestamp-field when it is not RFC 3339, written as the Go reference time, such as 2006-01-02 15:04:05.",
        ),
      },
      ["dataset_id", "events"],
    ),
    ...returns(
      "result",
      s.looseObject("What Axiom stored.", {
        ingested: s.integer("Number of stored events."),
        failed: s.integer("Number of refused events."),
        failures: s.array(
          "Why events were refused.",
          s.looseObject({
            timestamp: s.string("Time of the refused event."),
            error: s.string("Reason."),
          }),
        ),
        messages: s.array(
          "Warnings, such as new fields that Axiom dropped. Absent when there are none.",
          s.looseObject({ code: s.string("Kind of the warning."), msg: s.string("The warning.") }),
        ),
        processedBytes: s.integer("Number of bytes that Axiom processed."),
      }),
    ),
  },

  {
    name: "list_datasets",
    operationType: "read",
    description: "List Axiom datasets visible to the current token.",
    path: "/v2/datasets",
    inputSchema: s.object("The input payload for listing Axiom datasets.", {}),
    outputSchema: s.object("The response returned when listing Axiom datasets.", {
      datasets: s.array("The datasets returned by Axiom.", dataset),
    }),
    result: "datasets",
    empty: [],
  },
  {
    name: "get_dataset",
    operationType: "read",
    description: "Get an Axiom dataset by ID or unique name.",
    path: "/v2/datasets/{dataset_id}",
    inputSchema: datasetInput(),
    outputSchema: s.object("The response returned when getting an Axiom dataset.", { dataset }),
    result: "dataset",
  },
  {
    name: "create_dataset",
    operationType: "write",
    description: "Create an Axiom dataset. Its region cannot be changed later.",
    capability: "datasets|create",
    method: "POST",
    path: "/v2/datasets",
    query: ["referrer"],
    inputSchema: s.object(
      "The input payload for creating an Axiom dataset.",
      {
        name: s.nonEmptyString("The unique Axiom dataset name."),
        description: s.string("The dataset description."),
        edgeDeployment: s.nonEmptyString(
          "The region that stores the data, such as cloud.us-east-1.aws. Without it, Axiom uses the default region of the organization. Another region needs an add-on.",
        ),
        kind: s.stringEnum("The Axiom dataset kind. The default is axiom:events:v1.", [
          "otel:metrics:v1",
          "otel:traces:v1",
          "otel:logs:v1",
          "axiom:events:v1",
        ]),
        retentionDays: s.integer(
          "The number of days Axiom should retain data in the dataset. It cannot be more than the plan allows.",
        ),
        useRetentionPeriod: s.boolean("Axiom ignores it. Set retentionDays instead."),
        referrer: s.nonEmptyString("Optional referrer slug sent as the create dataset query parameter."),
      },
      {
        optional: ["description", "edgeDeployment", "kind", "retentionDays", "useRetentionPeriod", "referrer"],
      },
    ),
    outputSchema: s.object("The response returned when creating an Axiom dataset.", { dataset }),
    result: "dataset",
  },
  {
    name: "update_dataset",
    operationType: "destructive",
    description:
      "Replace the description and the retention of a dataset. A description that you leave out is cleared, and a retention that you leave out goes back to the default of the plan, which can delete old data.",
    capability: "datasets|update",
    method: "PUT",
    path: "/v2/datasets/{dataset_id}",
    inputSchema: datasetInput(
      {
        description: s.string("The dataset description."),
        retentionDays: s.nonNegativeInteger(
          "The number of days Axiom should retain data in the dataset. 0 means the default of the plan.",
        ),
        labelIds: assignLabelIds,
      },
      [],
    ),
    ...returns("dataset", dataset),
  },
  {
    name: "delete_dataset",
    operationType: "destructive",
    description:
      "Delete an Axiom dataset by ID or unique name, with all of its data, for good. A dataset that another organization shares is only removed from this organization.",
    capability: "datasets|delete",
    method: "DELETE",
    path: "/v2/datasets/{dataset_id}",
    inputSchema: datasetInput(),
    outputSchema: s.object("The response returned when deleting an Axiom dataset.", {
      deleted: s.boolean("Whether the delete request completed successfully."),
    }),
  },
  {
    name: "trim_dataset",
    operationType: "destructive",
    description: "Delete the data of a dataset that is older than a given age. The deletion runs in the background.",
    capability: "trim|update",
    method: "POST",
    path: "/v2/datasets/{dataset_id}/trim",
    inputSchema: datasetInput(
      { maxDuration: s.nonEmptyString("Age of the oldest data to keep, as a Go duration such as 720h for 30 days.") },
      ["maxDuration"],
    ),
    ...returns("job", datasetJob),
  },
  {
    name: "vacuum_dataset",
    operationType: "destructive",
    description:
      "Remove the fields from the schema of a dataset that no stored event has any more. Events are not deleted. It works once an hour for each dataset and not for metrics datasets.",
    capability: "vacuum|update",
    method: "POST",
    path: "/v2/datasets/{dataset_id}/vacuum",
    inputSchema: datasetInput(),
    ...returns("job", datasetJob),
  },
  {
    name: "list_dataset_fields",
    operationType: "read",
    description:
      "List the fields of a dataset with their types. Use it before you write an APL query. A token without datasets|read can run the APL query ['web-logs'] | getschema instead. For a metrics dataset, use list_metrics.",
    capability: "datasets|read",
    path: "/v2/datasets/{dataset_id}/fields",
    inputSchema: datasetInput(),
    ...returnsList("fields", "The fields.", field),
  },
  {
    name: "get_dataset_field",
    operationType: "read",
    description: "Get the type, unit, description, and visibility of one field of a dataset.",
    capability: "datasets|read",
    path: "/v2/datasets/{dataset_id}/fields/{field_id}",
    inputSchema: datasetInput({ field_id: fieldId }, ["field_id"]),
    ...returns("field", field),
  },
  {
    name: "update_dataset_field",
    operationType: "destructive",
    description:
      "Replace the unit, the description, and the visibility of a field. A setting that you leave out is cleared.",
    capability: "datasets|update",
    method: "PUT",
    path: "/v2/datasets/{dataset_id}/fields/{field_id}",
    // Axiom requires name and type in the body and ignores both.
    prepare: (input) => ({ ...input, name: input.field_id, type: "string" }),
    inputSchema: datasetInput(
      {
        field_id: fieldId,
        unit: s.string("Unit of the values, such as ms or decbytes."),
        description: s.string("Field description."),
        hidden: s.boolean("Whether Axiom hides the field in its console."),
      },
      ["field_id"],
    ),
    ...returns("field", field),
  },
  {
    name: "delete_dataset_field",
    operationType: "destructive",
    description:
      "Delete one field from the schema of a dataset. This cannot be undone: queries no longer find the values that are stored now. New events with the field create it again. The deletion runs in the background and can take hours. Axiom refuses system fields such as _time, map fields, and metrics datasets. It accepts one deletion in 5 minutes for each dataset, so use delete_dataset_fields for several fields.",
    capability: "vacuum|update",
    method: "DELETE",
    path: "/v2/datasets/{dataset_id}/fields/{field_id}",
    inputSchema: datasetInput({ field_id: fieldId }, ["field_id"]),
    ...returns("job", fieldDeletionJob),
  },
  {
    name: "delete_dataset_fields",
    operationType: "destructive",
    description:
      "Delete several fields from the schema of a dataset. This cannot be undone: queries no longer find the values that are stored now. New events with the fields create them again. The deletion runs in the background and can take hours. Axiom refuses system fields such as _time, map fields, and metrics datasets. It accepts one deletion in 5 minutes for each dataset.",
    capability: "vacuum|update",
    method: "POST",
    path: "/v2/datasets/{dataset_id}/delete-fields",
    inputSchema: datasetInput({ fields: s.stringArray("Names of the fields.", { minItems: 1 }) }, ["fields"]),
    ...returns("job", fieldDeletionJob),
  },
  {
    name: "list_map_fields",
    operationType: "read",
    description:
      "List the map fields of a dataset. A map field stores its nested keys as one field, which keeps the number of fields low.",
    capability: "datasets|read",
    path: "/v2/datasets/{dataset_id}/mapfields",
    inputSchema: datasetInput(),
    ...mapFieldNames,
  },
  {
    name: "create_map_field",
    operationType: "write",
    description: "Turn a field into a map field. Only events that arrive afterwards are stored that way.",
    capability: "datasets|update",
    method: "POST",
    path: "/v2/datasets/{dataset_id}/mapfields",
    inputSchema: datasetInput({ name: s.nonEmptyString("Field name.") }, ["name"]),
    ...returns("mapField", s.looseObject("The map field.", { name: s.string("Field name.") })),
  },
  {
    name: "replace_map_fields",
    operationType: "destructive",
    description:
      "Replace the list of map fields of a dataset. A field that is not in the list stops being a map field.",
    capability: "datasets|update",
    method: "PUT",
    path: "/v2/datasets/{dataset_id}/mapfields",
    body: "mapFields",
    inputSchema: datasetInput(
      { mapFields: s.stringArray("Names of all fields that should be map fields.", { uniqueItems: true }) },
      ["mapFields"],
    ),
    ...mapFieldNames,
  },
  {
    name: "delete_map_field",
    operationType: "destructive",
    description: "Turn a map field back into a normal field. The field and its data stay.",
    capability: "datasets|update",
    method: "DELETE",
    path: "/v2/datasets/{dataset_id}/mapfields/{map_field_name}",
    inputSchema: datasetInput({ map_field_name: s.nonEmptyString("Name of the map field.") }, ["map_field_name"]),
    ...returnsDeleted,
  },
];

/** Keep every field of an event, because Axiom sends the query ID and the reason of a failure outside of `data`. */
function readServerSentEvents(text: string): Record<string, unknown>[] {
  return text.split(/\r?\n\r?\n/).flatMap((block) => {
    const event: Record<string, unknown> = {};
    for (const line of block.split(/\r?\n/)) {
      const [name, ...rest] = line.split(":");
      if (!name) continue;
      const value = rest.join(":").replace(/^ /, "");
      event[name] = Object.hasOwn(event, name) ? `${event[name]}\n${value}` : value;
    }
    if (typeof event.data === "string") event.data = readEventData(event.data);
    return Object.keys(event).length > 0 ? [event] : [];
  });
}

/** Axiom does not document that every event holds JSON, so any other content stays text. */
function readEventData(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}
