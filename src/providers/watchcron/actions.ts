import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "watchcron";

const checkUuid = s.uuid("The check UUID, as returned by list_checks.");
const monitorUuid = s.uuid("The uptime monitor UUID, as returned by list_http_monitors.");
const page = s.positiveInteger("The page to return. Defaults to 1.");
const perPage = s.positiveInteger("The number of results on a page. Defaults to 25.");
const nullableTime = (description: string) => s.nullableString(`${description} as an ISO 8601 time, or null.`);

const pagination = s.looseRequiredObject("Details about the list.", {
  pagination: s.looseRequiredObject("The position in the list.", {
    total: s.integer("The number of results on all pages."),
    per_page: s.integer("The number of results on a page."),
    current_page: s.integer("The number of this page."),
    last_page: s.integer("The number of the last page."),
  }),
});
const listOutput = (description: string, item: JsonSchema) =>
  s.looseRequiredObject(description, { data: s.array("The results on this page.", item), meta: pagination });

const checkSchema = s.looseRequiredObject(
  "A check, which expects a ping from one scheduled job.",
  {
    uuid: s.string("The check UUID."),
    name: s.string("The check name."),
    description: s.nullableString("The check description."),
    status: s.string("new (no ping yet), up, grace (late, within the grace period), down or paused."),
    schedule_type: s.string("simple for a fixed interval or cron for a cron expression."),
    period_seconds: s.nullableInteger("The seconds between runs for a simple schedule."),
    cron_expression: s.nullableString("The cron expression for a cron schedule."),
    timezone: s.nullableString("The IANA time zone of the cron expression."),
    grace_seconds: s.nullableInteger("The seconds a ping may be late before an alert."),
    tags: s.nullable(s.array("The check tags.", s.string("A tag."))),
    is_paused: s.boolean("Whether monitoring is paused."),
    ping_url: s.string(
      "The URL the job calls when it finishes. Keep it private: anyone who has it can report the job.",
    ),
    last_ping_at: nullableTime("The last ping"),
    next_expected_at: nullableTime("The next expected ping"),
    created_at: s.string("The creation time in ISO 8601 format."),
    updated_at: s.string("The time of the last change in ISO 8601 format."),
  },
  {
    optional: [
      "description",
      "period_seconds",
      "cron_expression",
      "timezone",
      "grace_seconds",
      "tags",
      "last_ping_at",
      "next_expected_at",
      "created_at",
      "updated_at",
    ],
  },
);

const monitorSchema = s.looseRequiredObject(
  "An uptime monitor, which requests one URL at an interval.",
  {
    uuid: s.string("The monitor UUID."),
    name: s.string("The monitor name."),
    url: s.string("The monitored URL."),
    method: s.string("The HTTP method of the request."),
    status: s.string("new (not checked yet), up, down or paused."),
    interval_seconds: s.integer("The seconds between requests."),
    timeout_seconds: s.integer("The seconds to wait for a response."),
    expected_status_code: s.nullableInteger("The HTTP status that counts as up, or null for any 2xx."),
    keyword: s.nullableString("The text looked for in the response."),
    keyword_absent: s.boolean("Whether finding the keyword counts as down instead of up."),
    ssl_check: s.boolean("Whether the SSL certificate is monitored."),
    ssl_expiry_at: nullableTime("The end of the SSL certificate"),
    is_active: s.boolean("Whether the monitor runs. False while it is paused."),
    last_checked_at: nullableTime("The last request"),
    last_response_time_ms: s.nullableInteger("The last response time in milliseconds."),
    last_status_code: s.nullableInteger("The last HTTP status."),
    last_error: s.nullableString("The last error, or null when the last request succeeded."),
    created_at: s.string("The creation time in ISO 8601 format."),
  },
  {
    optional: [
      "method",
      "interval_seconds",
      "timeout_seconds",
      "expected_status_code",
      "keyword",
      "keyword_absent",
      "ssl_check",
      "ssl_expiry_at",
      "is_active",
      "last_checked_at",
      "last_response_time_ms",
      "last_status_code",
      "last_error",
      "created_at",
    ],
  },
);

export const watchcronActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_checks",
    operationType: "read",
    description:
      "List the cron job checks of the project with their status, last ping and next expected ping. Use it to see which jobs are late or down.",
    inputSchema: s.actionInput(
      { tag: s.nonEmptyString("Return only checks with exactly this tag."), per_page: perPage, page },
      [],
      "Filters and paging.",
    ),
    outputSchema: listOutput("A page of checks.", checkSchema),
  }),
  defineProviderAction(service, {
    name: "get_check",
    operationType: "read",
    description: "Get one cron job check with its schedule, status and ping URL.",
    inputSchema: s.actionInput({ uuid: checkUuid }, ["uuid"], "The check to read."),
    outputSchema: checkSchema,
  }),
  defineProviderAction(service, {
    name: "create_check",
    operationType: "write",
    description:
      "Create a check for a cron job or another scheduled script. The job must then call the returned ping_url after each successful run; WatchCron alerts when that call is late.",
    inputSchema: s.object(
      {
        name: s.nonEmptyString("The check name.", { maxLength: 255 }),
        description: s.string("What the job does.", { maxLength: 1000 }),
        schedule_type: s.stringEnum(
          "simple for a job that runs at a fixed interval (give period_seconds) or cron for a cron expression (give cron_expression).",
          ["simple", "cron"],
        ),
        period_seconds: s.integer("The seconds between runs. Required for a simple schedule.", { minimum: 60 }),
        cron_expression: s.nonEmptyString(
          "A standard five-field cron expression, such as 0 3 * * *. Required for a cron schedule.",
          { maxLength: 100 },
        ),
        timezone: s.nonEmptyString(
          "The IANA time zone of the server that runs the job, such as Europe/Berlin. Defaults to UTC.",
        ),
        grace_seconds: s.nonNegativeInteger("The seconds a ping may be late before WatchCron alerts."),
        tags: s.array("Tags for filtering checks.", s.nonEmptyString("A tag.", { maxLength: 50 })),
      },
      {
        required: ["name", "schedule_type"],
        description: "The check to create.",
        oneOf: [
          { properties: { schedule_type: { const: "simple" } }, required: ["period_seconds"] },
          { properties: { schedule_type: { const: "cron" } }, required: ["cron_expression"] },
        ],
      },
    ),
    outputSchema: checkSchema,
  }),
  defineProviderAction(service, {
    name: "pause_check",
    operationType: "write",
    description:
      "Pause a check so that missed pings raise no alert, or resume it. A resumed check starts again as new and waits for its next ping.",
    inputSchema: s.actionInput(
      { uuid: checkUuid, paused: s.boolean("true pauses the check and false resumes it.") },
      ["uuid", "paused"],
      "The check to pause or resume.",
    ),
    outputSchema: checkSchema,
  }),
  defineProviderAction(service, {
    name: "list_check_pings",
    operationType: "read",
    description: "List the pings that a check received, newest first, with the run time of the job where it is known.",
    inputSchema: s.actionInput({ uuid: checkUuid, per_page: perPage, page }, ["uuid"], "The check and paging."),
    outputSchema: listOutput(
      "A page of pings.",
      s.looseRequiredObject(
        "A ping from the job.",
        {
          type: s.string("success, start, fail or log."),
          remote_ip: s.nullableString("The IP address that sent the ping."),
          duration_ms: s.nullableInteger("The milliseconds since the start ping, or null."),
          created_at: s.string("The time of the ping in ISO 8601 format."),
        },
        { optional: ["remote_ip", "duration_ms"] },
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "list_http_monitors",
    operationType: "read",
    description: "List the uptime monitors of the project with their status, last response and SSL certificate end.",
    inputSchema: s.actionInput(
      {
        status: s.stringEnum("Return only monitors with this status.", ["up", "down", "paused", "new"]),
        per_page: perPage,
        page,
      },
      [],
      "Filters and paging.",
    ),
    outputSchema: listOutput("A page of uptime monitors.", monitorSchema),
  }),
  defineProviderAction(service, {
    name: "get_http_monitor",
    operationType: "read",
    description: "Get one uptime monitor with its settings and last result.",
    inputSchema: s.actionInput({ uuid: monitorUuid }, ["uuid"], "The monitor to read."),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "create_http_monitor",
    operationType: "write",
    description: "Create an uptime monitor that requests a URL at an interval and alerts when the URL is down.",
    inputSchema: s.actionInput(
      {
        name: s.nonEmptyString("The monitor name.", { maxLength: 255 }),
        url: s.string({ format: "uri", maxLength: 2048, description: "The URL to monitor." }),
        method: s.stringEnum("The HTTP method. Defaults to GET.", [
          "GET",
          "POST",
          "PUT",
          "PATCH",
          "DELETE",
          "HEAD",
          "OPTIONS",
        ]),
        interval_seconds: s.integer(
          "The seconds between requests. The Starter plan allows 60 and the Pro and Business plans 30. Defaults to 300.",
          { minimum: 30 },
        ),
        timeout_seconds: s.integer("The seconds to wait for a response. Defaults to 10.", { minimum: 1, maximum: 60 }),
        expected_status_code: s.integer("The HTTP status that counts as up. Any 2xx counts when it is omitted.", {
          minimum: 100,
          maximum: 599,
        }),
        keyword: s.nonEmptyString("Text to look for in the response.", { maxLength: 255 }),
        keyword_absent: s.boolean("Alert when the keyword is found instead of when it is missing."),
        grace_period_seconds: s.nonNegativeInteger("The seconds to wait after a failure before WatchCron alerts."),
        response_time_threshold_ms: s.nonNegativeInteger("Alert when a response takes longer than this."),
        ssl_check: s.boolean("Also monitor the SSL certificate."),
        ssl_expiry_days_warn: s.positiveInteger("Warn this many days before the SSL certificate ends."),
      },
      ["name", "url"],
      "The monitor to create.",
    ),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "pause_http_monitor",
    operationType: "write",
    description: "Pause an uptime monitor so that it sends no requests and no alerts, or resume it.",
    inputSchema: s.actionInput(
      { uuid: monitorUuid, paused: s.boolean("true pauses the monitor and false resumes it.") },
      ["uuid", "paused"],
      "The monitor to pause or resume.",
    ),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "list_http_monitor_logs",
    operationType: "read",
    description: "List the results of an uptime monitor, newest first, with the HTTP status, response time and error.",
    inputSchema: s.actionInput({ uuid: monitorUuid, per_page: perPage, page }, ["uuid"], "The monitor and paging."),
    outputSchema: listOutput(
      "A page of results.",
      s.looseRequiredObject(
        "The result of one request.",
        {
          status: s.string("up or down."),
          status_code: s.nullableInteger("The HTTP status, or null when there was no response."),
          response_time_ms: s.nullableInteger("The response time in milliseconds."),
          error: s.nullableString("The error, or null when the request succeeded."),
          checked_at: s.string("The time of the request in ISO 8601 format."),
        },
        { optional: ["status_code", "response_time_ms", "error"] },
      ),
    ),
  }),
];
