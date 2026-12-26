import type { JsonSchema } from "../../core/types.ts";
import type { AxiomOperation } from "./operation.ts";

import { s } from "../../core/json-schema.ts";
import {
  assignedLabels,
  assignLabelIds,
  excludeLabels,
  labelIdFilter,
  labelNameFilters,
  returns,
  returnsDeleted,
  returnsList,
} from "./operation.ts";

const saveFields: Record<string, JsonSchema> = {
  createdAt: s.dateTime("Time of the creation."),
  createdByAgent: s.boolean("Whether the MCP server of Axiom created it."),
  updatedAt: s.dateTime("Time of the last change."),
};

const monitorId = s.nonEmptyString("Monitor ID, as list_monitors returns it.");

const monitorFields: Record<string, JsonSchema> = {
  name: s.nonEmptyString("Monitor name."),
  type: s.stringEnum(
    "What triggers the monitor. Threshold compares a number with threshold. MatchEvent looks for matching events. AnomalyDetection looks for values that differ from those of earlier days. NewValues looks for values in the column trackedValue that did not occur before, and sends one notification for each of them.",
    ["Threshold", "MatchEvent", "AnomalyDetection", "NewValues"],
  ),
  description: s.string("Monitor description."),
  aplQuery: s.string(
    "The APL query that the monitor runs on an events dataset, such as ['web-logs'] | where status >= 500 | summarize count().",
  ),
  mplQuery: s.string(
    "The MPL query that the monitor runs on a metrics dataset, in place of aplQuery. Read get_mpl_reference for the language.",
  ),
  columnName: s.string("Column of the query result that the monitor checks."),
  intervalMinutes: s.positiveInteger("Minutes between two runs."),
  rangeMinutes: s.positiveInteger(
    "How many minutes of data each run reads. For a NewValues monitor, the default is intervalMinutes, and a lower value is not allowed.",
  ),
  secondDelay: s.integer(
    "Seconds by which the time range of each run moves back, so that data that arrives late counts too. With 60, a run at 12:00 reads data up to 11:59.",
    { maximum: 86_400 },
  ),
  operator: s.stringEnum(
    "For Threshold monitors. How the value is compared with threshold: Below (<), BelowOrEqual (<=), Above (>), or AboveOrEqual (>=). AboveOrBelow triggers when the value is outside a range.",
    ["Below", "BelowOrEqual", "Above", "AboveOrEqual", "AboveOrBelow"],
  ),
  threshold: s.number("For Threshold monitors. The number that the value is compared with."),
  compareDays: s.integer("For AnomalyDetection monitors. How many earlier days the value is compared with.", {
    maximum: 7,
  }),
  tolerance: s.number(
    "For AnomalyDetection monitors. By how many percent the value may differ before the monitor triggers.",
    {
      maximum: 100,
    },
  ),
  trackedValue: s.string(
    "For NewValues monitors only, and required for them. Column of the query result that the monitor checks for new values.",
  ),
  lookbackDays: s.positiveInteger(
    "For NewValues monitors only. A value is new when it did not occur in this number of days.",
  ),
  backfillDays: s.integer(
    "For NewValues monitors only. Values from this number of days before the first run count as known, so they do not trigger the monitor. It must not be more than lookbackDays. 0 turns this off.",
  ),
  triggerFromNRuns: s.integer(
    "For Threshold and AnomalyDetection monitors. How many of the latest runs count, with the current one. It works only together with triggerAfterNPositiveResults.",
  ),
  triggerAfterNPositiveResults: s.integer(
    "For Threshold and AnomalyDetection monitors. How many of the runs in triggerFromNRuns must meet the condition, and the current run must be one of them. With 3 in both fields, the monitor triggers after 3 such runs in a row. With 0 or without it, one run is enough. Axiom lowers a value that is above triggerFromNRuns.",
  ),
  alertOnNoData: s.boolean("Whether the monitor also alerts when there is no data."),
  notifierIds: s.stringArray(
    "IDs of the notifiers that get the notifications, as list_notifiers returns them. Without a notifier, the monitor sends nothing.",
  ),
  notifyByGroup: s.boolean("Whether the monitor notifies by group of the query result."),
  notifyEveryRun: s.boolean("Whether every run sends a notification."),
  includeChart: s.boolean("Whether a notification contains a chart of the query."),
  resolvable: s.boolean("Whether a person can resolve the alert by hand."),
  skipResolved: s.boolean("Whether the monitor skips resolved alerts."),
  disabled: s.boolean("Whether the monitor is off."),
  disabledUntil: s.nullable(
    s.dateTime(
      "Time in RFC 3339 until which the monitor is off, such as 2026-12-01T00:00:00Z. Null means no such time.",
    ),
  ),
};

const monitorInput: Record<string, JsonSchema> = { ...monitorFields, labelIds: assignLabelIds };

const monitor = s.looseObject("The monitor.", {
  id: s.string("Monitor ID."),
  ...monitorFields,
  datasets: s.array("Names of the datasets that the query reads.", s.string()),
  lastError: s.string("The latest error of a run."),
  createdBy: s.string("User ID of the creator."),
  ...saveFields,
  ...assignedLabels,
});

const historyEntry = s.looseObject("One notification or one run.", {
  checkId: s.string("Monitor ID."),
  kind: s.stringEnum("What the entry is.", ["notification", "run"]),
  name: s.string("Title of the notification, such as Triggered: High error rate. For a run, the monitor name."),
  state: s.stringEnum(
    "For a notification, open when the monitor triggered and closed when it resolved. For a run, the state of the alert after it, or error when the run failed.",
    ["open", "closed", "error"],
  ),
  timestamp: s.dateTime("Time of the run, or time at which Axiom recorded the delivery of the notification."),
  run: s.looseObject("The run. Absent for a notification.", {
    runId: s.string("Run ID. The entries for the groups of one run share it."),
    matchingValue: s.number("The value that the run checked."),
    groupValues: s.string("Values that identify the group. Absent when the monitor does not group its results."),
    error: s.string("Why the run failed."),
    queryStartTime: s.nullable(s.dateTime("Start of the time range that the run read.")),
    queryEndTime: s.nullable(s.dateTime("End of the time range that the run read.")),
  }),
});

const notifierId = s.nonEmptyString("Notifier ID, as list_notifiers returns it.");

const messageTemplate = s.actionInput(
  {
    title: s.string("Template of the title, such as {{.Action}}: {{.Name}}."),
    body: s.string("Template of the text, such as The value is {{.Value}} and the limit is {{.Threshold}}."),
  },
  [],
  "Go templates for the message. Without a title or a body, Axiom uses its own. The variables include {{.Title}}, {{.Body}}, {{.Name}}, {{.Action}}, {{.Value}}, {{.Threshold}}, {{.Labels}}, {{.Groups}}, and {{.MatchedEvent}}. When a template fails, Axiom sends its own message.",
);

const notifierChannels: Record<string, JsonSchema> = {
  email: s.actionInput(
    { emails: s.stringArray("Email addresses that get the notifications."), messageTemplate },
    [],
    "Email.",
  ),
  slack: s.actionInput(
    { slackUrl: s.string("URL of the incoming webhook."), messageTemplate },
    [],
    "Slack, with an incoming webhook.",
  ),
  discord: s.actionInput(
    {
      discordChannel: s.string("ID of the Discord channel."),
      discordToken: s.string(
        "Token of the bot. The API documents of Axiom show it after the word Bot, such as Bot abc123.",
      ),
      messageTemplate,
    },
    [],
    "Discord, with a bot.",
  ),
  discordWebhook: s.actionInput(
    { discordWebhookUrl: s.string("URL of the Discord webhook."), messageTemplate },
    [],
    "Discord, with a webhook.",
  ),
  microsoftTeams: s.actionInput(
    { microsoftTeamsUrl: s.string("URL of the Microsoft Teams webhook."), messageTemplate },
    [],
    "Microsoft Teams, with a webhook.",
  ),
  pagerduty: s.actionInput(
    {
      routingKey: s.string("Integration key that decides where PagerDuty sends the alert."),
      token: s.string("API token of PagerDuty."),
    },
    [],
    "PagerDuty.",
  ),
  opsgenie: s.actionInput(
    {
      apiKey: s.string("API key of Opsgenie."),
      isEU: s.boolean("Whether the Opsgenie account is in the EU region."),
    },
    [],
    "Opsgenie.",
  ),
  jiraServiceManagement: s.actionInput(
    { apiKey: s.nonEmptyString("API key of an API integration in Jira Service Management.") },
    ["apiKey"],
    "Alerts in Jira Service Management.",
  ),
  webhook: s.actionInput(
    { url: s.string("URL that gets the notifications.") },
    [],
    "A webhook with the message format of Axiom. Use customWebhook to set the headers and the body.",
  ),
  customWebhook: s.actionInput(
    {
      url: s.nonEmptyString("URL that gets the notifications. It must use HTTPS."),
      body: s.nonEmptyString(
        'Go template of the JSON body, such as {"text": {{jsonString .Title}}, "value": {{.Value}}}. The variables include .Action (Open or Closed), .Name, .Title, .Body, .Description, .Value, .Threshold, .MonitorURL, and .QueryURL. jsonString quotes a text. Use jsonObject for .MatchedEvent, and jsonArray for .GroupKeys, .GroupValues, and .Labels.',
      ),
      headers: s.record("HTTP headers of the request, by name.", s.string()),
      secretHeaders: s.record("HTTP headers with secret values, such as Authorization, by name.", s.string()),
    },
    ["url", "body"],
    "A webhook with your own headers and body.",
  ),
  amp: s.actionInput(
    {
      webhookUrl: s.nonEmptyString(
        "The secret HTTPS URL that createWebhook of the Amp plugin gives. Answers contain it in encrypted form. Send that form back in update_notifier to keep the URL.",
      ),
    },
    ["webhookUrl"],
    'An Amp plugin. It must accept a JSON body such as {"text": "..."}.',
  ),
  chatgptWorkspaceAgent: s.actionInput(
    {
      triggerId: s.nonEmptyString("Trigger ID of the API channel, which starts with agtch_."),
      token: s.nonEmptyString("Access token of ChatGPT. It needs the scope Workspace Agents."),
    },
    ["triggerId", "token"],
    "The API channel of a published ChatGPT workspace agent.",
  ),
  claudeCode: s.actionInput(
    {
      routineId: s.nonEmptyString("Routine ID from the API trigger of the routine."),
      token: s.nonEmptyString("Bearer token of the routine."),
    },
    ["routineId", "token"],
    "A Claude Code routine.",
  ),
  cursor: s.actionInput(
    {
      webhookUrl: s.nonEmptyString("Webhook URL of the automation."),
      token: s.nonEmptyString("Bearer token of the webhook."),
    },
    ["webhookUrl", "token"],
    "A Cursor automation.",
  ),
};

const notifierInput: Record<string, JsonSchema> = {
  name: s.nonEmptyString("Notifier name."),
  properties: s.object("The channel and its settings. Set exactly one channel.", notifierChannels, {
    minProperties: 1,
    maxProperties: 1,
  }),
  disabledUntil: s.dateTime(
    "Time in RFC 3339 until which the notifier is off, such as 2026-12-01T00:00:00Z. Without it, the notifier is on.",
  ),
  labelIds: assignLabelIds,
};

const notifier = s.looseObject("The notifier.", {
  id: s.string("Notifier ID."),
  name: s.string("Notifier name."),
  properties: s.looseObject(
    "The channel and its settings, which can be secret.",
    Object.fromEntries(
      Object.entries(notifierChannels).map(([name, channel]) => [name, { ...channel, additionalProperties: true }]),
    ),
  ),
  disabled: s.boolean(
    "Whether Axiom turned the notifier off because deliveries failed again and again. It is false when a user set disabledUntil.",
  ),
  disabledUntil: s.nullableString("Time until which the notifier is off. Null when it is on."),
  lastError: s.string("The error for which Axiom turned the notifier off. Always empty for email."),
  createdBy: s.string("Email address or user ID of the creator."),
  ...saveFields,
  ...assignedLabels,
});

const annotationId = s.nonEmptyString("Annotation ID, which starts with ann_.", { pattern: "^ann_" });

const annotationFields: Record<string, JsonSchema> = {
  datasets: s.stringArray("Names of the datasets whose charts show the annotation.", { minItems: 1 }),
  type: s.nonEmptyString(
    "Type of the event, such as deploy or config-change. Use only lowercase letters, digits, and hyphens.",
    { maxLength: 256, pattern: "^[a-z0-9-]+$" },
  ),
  title: s.string("Short text that the charts show.", { maxLength: 256 }),
  description: s.string("Longer text about the event.", { maxLength: 512 }),
  url: s.string("Link to more about the event, such as a pull request.", { maxLength: 512 }),
  time: s.dateTime("Time of the event in RFC 3339, such as 2026-12-01T00:00:00Z. It must not be in the future."),
  endTime: s.dateTime("End of an event that lasted, in RFC 3339. It must not be before time."),
};

const annotation = s.looseObject("The annotation.", {
  id: s.string("Annotation ID."),
  ...annotationFields,
  endTime: s.nullable(s.dateTime("End of the event.")),
});

export const alertingOperations: readonly AxiomOperation[] = [
  {
    name: "list_monitors",
    operationType: "read",
    description:
      "List the monitors with their settings and their latest error, sorted by name. The list has only monitors with at least one dataset that the token may query, so an empty list can mean that the token has no query access. With label and labelIds together, a monitor must match both.",
    capability: "monitors|read",
    path: "/v2/monitors",
    inputSchema: s.actionInput({ exclude: excludeLabels, ...labelNameFilters, labelIds: labelIdFilter }),
    ...returnsList("monitors", "The monitors.", monitor),
  },
  {
    name: "get_monitor",
    operationType: "read",
    description:
      "Get the settings and the latest error of one monitor. The token also needs query access to the datasets of the monitor. Without it, Axiom answers that the monitor does not exist.",
    capability: "monitors|read",
    path: "/v2/monitors/{monitor_id}",
    inputSchema: s.actionInput({ monitor_id: monitorId, exclude: excludeLabels }, ["monitor_id"]),
    ...returns("monitor", monitor),
  },
  {
    name: "create_monitor",
    operationType: "write",
    description:
      "Create a monitor, which runs a query at an interval and notifies its notifiers when the result meets a condition. Set aplQuery or mplQuery, and the fields that belong to the type. Axiom runs the query once before it saves the monitor, and saves nothing when the query fails.",
    capability: "monitors|create",
    method: "POST",
    path: "/v2/monitors",
    inputSchema: s.requireAnyProperty(s.actionInput(monitorInput, ["name", "type"]), ["aplQuery", "mplQuery"]),
    ...returns("monitor", monitor),
  },
  {
    name: "update_monitor",
    operationType: "destructive",
    description:
      "Replace the settings of a monitor and clear the current state of its alert. A setting that you leave out goes back to its default, except the labels, so read the monitor with get_monitor and send all settings that must stay. Axiom runs the query once before it saves the monitor, and saves nothing when the query fails.",
    capability: "monitors|update",
    method: "PUT",
    path: "/v2/monitors/{monitor_id}",
    inputSchema: s.requireAnyProperty(
      s.actionInput({ monitor_id: monitorId, ...monitorInput }, ["monitor_id", "name", "type"]),
      ["aplQuery", "mplQuery"],
    ),
    ...returns("monitor", monitor),
  },
  {
    name: "delete_monitor",
    operationType: "destructive",
    description: "Delete a monitor for good. The token also needs query access to the datasets of the monitor.",
    capability: "monitors|delete",
    method: "DELETE",
    path: "/v2/monitors/{monitor_id}",
    inputSchema: s.actionInput({ monitor_id: monitorId }, ["monitor_id"]),
    ...returnsDeleted,
  },
  {
    name: "get_monitor_history",
    operationType: "read",
    description:
      "List the notifications that a monitor sent in a time range, its runs, or both. A monitor without a notifier has no notifications, so ask for its runs. The token also needs query access to the datasets of the monitor.",
    capability: "monitors|read",
    path: "/v2/monitors/{monitor_id}/history",
    inputSchema: s.actionInput(
      {
        monitor_id: monitorId,
        startTime: s.dateTime("Start of the time range in RFC 3339, such as 2026-12-01T00:00:00Z."),
        endTime: s.dateTime("End of the time range in RFC 3339. It must not be before startTime."),
        kind: s.array(
          "What to list. The default is notification, which gives one entry for each notifier, and for email one for each address, even when the delivery failed. run gives one entry for each run, or for each group of a run, and at most the latest 1,000. With both, the latest entry comes first.",
          s.stringEnum(["notification", "run"]),
        ),
      },
      ["monitor_id", "startTime", "endTime"],
    ),
    ...returnsList("history", "The notifications and runs.", historyEntry),
  },

  {
    name: "list_notifiers",
    operationType: "read",
    description:
      "List the notifiers, sorted by name. A notifier sends the notifications of monitors to one channel, such as Slack or email. The answer contains the settings of the channel, such as webhook URLs and keys.",
    capability: "notifiers|read",
    path: "/v2/notifiers",
    inputSchema: s.actionInput({ exclude: excludeLabels, ...labelNameFilters }),
    ...returnsList("notifiers", "The notifiers.", notifier),
  },
  {
    name: "get_notifier",
    operationType: "read",
    description: "Get one notifier. The answer contains the settings of the channel, such as webhook URLs and keys.",
    capability: "notifiers|read",
    path: "/v2/notifiers/{notifier_id}",
    inputSchema: s.actionInput({ notifier_id: notifierId, exclude: excludeLabels }, ["notifier_id"]),
    ...returns("notifier", notifier),
  },
  {
    name: "create_notifier",
    operationType: "write",
    description:
      "Create a notifier, which sends the notifications of monitors to one channel, such as Slack or email. A monitor uses it when its notifierIds contain the ID. Axiom refuses a channel that is not enabled for the organization, and the Personal plan has only email and Discord. The answer contains the settings of the channel, such as webhook URLs and keys.",
    capability: "notifiers|create",
    method: "POST",
    path: "/v2/notifiers",
    inputSchema: s.actionInput(notifierInput, ["name", "properties"]),
    ...returns("notifier", notifier),
  },
  {
    name: "update_notifier",
    operationType: "destructive",
    description:
      "Replace the name, the channel, and disabledUntil of a notifier. A setting that you leave out is cleared, except the labels, so read the notifier with get_notifier and send all settings that must stay. The answer contains the settings of the channel, such as webhook URLs and keys.",
    capability: "notifiers|update",
    method: "PUT",
    path: "/v2/notifiers/{notifier_id}",
    inputSchema: s.actionInput({ notifier_id: notifierId, ...notifierInput }, ["notifier_id", "name", "properties"]),
    ...returns("notifier", notifier),
  },
  {
    name: "delete_notifier",
    operationType: "destructive",
    description:
      "Delete a notifier for good. Axiom refuses it while a monitor uses the notifier, so take the ID out of the notifierIds of every monitor first.",
    capability: "notifiers|delete",
    method: "DELETE",
    path: "/v2/notifiers/{notifier_id}",
    inputSchema: s.actionInput({ notifier_id: notifierId }, ["notifier_id"]),
    ...returnsDeleted,
  },

  {
    name: "list_annotations",
    operationType: "read",
    description:
      "List the annotations. An annotation marks an event, such as a deployment, on the charts of datasets. Annotations that are older than the longest data retention of the organization are not in the list.",
    capability: "annotations|read",
    path: "/v2/annotations",
    inputSchema: s.object(
      "Action input.",
      {
        datasets: s.stringArray("Return only annotations of these dataset names."),
        types: s.stringArray("Return only annotations of these types, such as deploy."),
        start: s.dateTime("Start of the time range in RFC 3339, such as 2026-12-01T00:00:00Z. It needs end."),
        end: s.dateTime("End of the time range in RFC 3339. It needs start and must not be before it."),
      },
      { dependentRequired: { start: ["end"], end: ["start"] } },
    ),
    ...returnsList("annotations", "The annotations.", annotation),
  },
  {
    name: "get_annotation",
    operationType: "read",
    description: "Get one annotation, which marks an event on the charts of datasets.",
    capability: "annotations|read",
    path: "/v2/annotations/{annotation_id}",
    inputSchema: s.actionInput({ annotation_id: annotationId }, ["annotation_id"]),
    ...returns("annotation", annotation),
  },
  {
    name: "create_annotation",
    operationType: "write",
    description:
      "Create an annotation, which marks an event, such as a deployment, on the charts of one or more datasets. The datasets must exist. Without time, Axiom uses the time of the request.",
    capability: "annotations|create",
    method: "POST",
    path: "/v2/annotations",
    inputSchema: s.actionInput(annotationFields, ["datasets", "type"]),
    ...returns("annotation", annotation),
  },
  {
    name: "update_annotation",
    operationType: "write",
    description:
      "Change the fields of an annotation that you send. All other fields stay. A field cannot be cleared, because Axiom ignores an empty value.",
    capability: "annotations|update",
    method: "PUT",
    path: "/v2/annotations/{annotation_id}",
    inputSchema: s.actionInput({ annotation_id: annotationId, ...annotationFields }, ["annotation_id"]),
    ...returns("annotation", annotation),
  },
  {
    name: "delete_annotation",
    operationType: "destructive",
    description: "Delete an annotation for good.",
    capability: "annotations|delete",
    method: "DELETE",
    path: "/v2/annotations/{annotation_id}",
    inputSchema: s.actionInput({ annotation_id: annotationId }, ["annotation_id"]),
    ...returnsDeleted,
  },
];
