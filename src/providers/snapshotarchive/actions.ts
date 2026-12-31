import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "snapshotarchive";

const monitorId = s.positiveInteger("The monitor ID, as returned by list_monitors.");
const snapshotId = s.uuid("The snapshot ID, as returned by list_snapshots or trigger_snapshot.");
const page = s.positiveInteger("The page to return. Defaults to 1.");
const perPage = s.positiveInteger("The number of results on a page. Defaults to 20.");
const isoTime = (description: string) => s.nonEmptyString(description);
const nullableTime = (description: string) => s.nullableString(`${description} as an ISO 8601 time, or null.`);
const selector = (description: string) => s.nonEmptyString(description, { maxLength: 500 });

const listOutput = (description: string, item: JsonSchema) =>
  s.looseRequiredObject(description, {
    data: s.array("The results on this page.", item),
    meta: s.looseRequiredObject("The position in the list.", {
      current_page: s.integer("The number of this page."),
      per_page: s.integer("The number of results on a page."),
      total: s.integer("The number of results on all pages."),
      last_page: s.integer("The number of the last page."),
    }),
  });

const monitorSchema = s.looseRequiredObject(
  "A monitor, which captures one URL on a schedule.",
  {
    id: s.integer("The monitor ID."),
    url: s.string("The captured URL."),
    name: s.nullableString("The display name."),
    status: s.string("active, paused, error, or plan_exceeded when the plan has no room for it."),
    frequency_minutes: s.integer("The minutes between captures."),
    device_type: s.string("desktop, tablet or mobile."),
    viewport_width: s.integer("The viewport width in pixels."),
    viewport_height: s.integer("The viewport height in pixels."),
    full_page: s.boolean("Whether the whole scrollable page is captured."),
    diff_enabled: s.boolean("Whether captures are compared with the one before."),
    last_snapshot_at: nullableTime("The last capture"),
    next_snapshot_at: nullableTime("The next capture"),
    project: s.nullable(
      s.looseObject("The project of the monitor, or null.", {
        id: s.integer("The project ID."),
        name: s.string("The project name."),
      }),
    ),
    created_at: s.string("The creation time in ISO 8601 format."),
  },
  {
    optional: [
      "name",
      "frequency_minutes",
      "device_type",
      "viewport_width",
      "viewport_height",
      "full_page",
      "diff_enabled",
      "last_snapshot_at",
      "next_snapshot_at",
      "project",
      "created_at",
    ],
  },
);

const snapshotSchema = s.looseRequiredObject(
  "One dated capture of a page.",
  {
    id: s.string("The snapshot ID."),
    monitor_id: s.integer("The ID of its monitor."),
    status: s.string("pending, processing, completed or failed."),
    http_status: s.nullableInteger("The HTTP status of the page."),
    response_time_ms: s.nullableInteger("The response time of the page in milliseconds."),
    page_weight_bytes: s.nullableInteger("The size of the page in bytes."),
    error_message: s.nullableString(
      "The reason of a failure. On a completed snapshot it says when a bot check or a popup was captured instead of the page.",
    ),
    files: s.nullable(
      s.looseObject("Links to the files. Use download_snapshot to get them.", {
        screenshot_url: s.nullableString("A temporary link to the screenshot, valid for one to two hours."),
        pdf_url: s.nullableString("The API address of the PDF. It needs the API key."),
        html_url: s.nullableString("A temporary link to the compressed page source, valid for one to two hours."),
      }),
    ),
    captured_at: nullableTime("The capture"),
    created_at: s.string("The creation time in ISO 8601 format."),
  },
  {
    optional: [
      "monitor_id",
      "http_status",
      "response_time_ms",
      "page_weight_bytes",
      "error_message",
      "files",
      "captured_at",
      "created_at",
    ],
  },
);

const snapshotReference = (description: string) =>
  s.nullable(
    s.looseObject(description, {
      id: s.string("The snapshot ID."),
      captured_at: nullableTime("The capture"),
    }),
  );

const usageCount = (description: string) =>
  s.looseObject(description, {
    used: s.integer("The number in use."),
    limit: s.nullableInteger("The number included in the plan."),
    remaining: s.nullableInteger("The number left."),
  });

export const snapshotarchiveActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_monitors",
    operationType: "read",
    description:
      "List the URLs that SnapshotArchive captures. Use the url filter to check whether a page is archived already.",
    inputSchema: s.actionInput(
      {
        url: s.nonEmptyString("Return only monitors whose URL contains this text."),
        name: s.nonEmptyString("Return only monitors whose name contains this text."),
        status: s.stringEnum("Return only monitors with this status.", ["active", "paused", "error", "plan_exceeded"]),
        tag: s.nonEmptyString("Return only monitors with exactly this tag."),
        project_id: s.positiveInteger("Return only monitors of this project."),
        per_page: perPage,
        page,
      },
      [],
      "Filters and paging.",
    ),
    outputSchema: listOutput("A page of monitors.", monitorSchema),
  }),
  defineProviderAction(service, {
    name: "get_monitor",
    operationType: "read",
    description: "Get one monitor with its settings, tags and latest snapshot.",
    inputSchema: s.actionInput({ monitor_id: monitorId }, ["monitor_id"], "The monitor to read."),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "create_monitor",
    operationType: "write",
    description:
      "Start archiving a URL on a schedule. The first capture starts within about a minute. Each monitor takes one URL of the plan. Captures exist only from this moment on; there is no older history.",
    inputSchema: s.actionInput(
      {
        url: s.string({ format: "uri", maxLength: 2048, description: "The URL to capture." }),
        name: s.nonEmptyString("The display name. Defaults to the host of the URL.", { maxLength: 255 }),
        project_id: s.positiveInteger("The project to put the monitor in."),
        frequency_minutes: s.positiveInteger(
          "The minutes between captures. The shortest interval depends on the plan; Pro allows 360. Defaults to 1440, once a day.",
        ),
        device_type: s.stringEnum("The device to emulate. Defaults to desktop.", ["desktop", "tablet", "mobile"]),
        viewport_width: s.integer("The viewport width in pixels. Defaults to 1280.", { minimum: 320, maximum: 3840 }),
        viewport_height: s.integer("The viewport height in pixels. Defaults to 800.", { minimum: 480, maximum: 2160 }),
        full_page: s.boolean("Capture the whole scrollable page. Defaults to true."),
        delay_seconds: s.integer("Seconds to wait before each capture.", { minimum: 0, maximum: 30 }),
        wait_for_selector: selector(
          "A CSS selector to wait for, up to 15 seconds. The page is captured as it is when nothing matches.",
        ),
        hide_selectors: s.array("CSS selectors of elements to hide.", selector("A CSS selector."), { minItems: 1 }),
        clip_selector: selector("A CSS selector of the element to capture instead of the page."),
        keep_cookie_banner: s.boolean("Leave cookie banners on the page. Defaults to false, which removes them."),
        disable_animations: s.boolean("Stop CSS animations and transitions."),
        diff_enabled: s.boolean("Compare each capture with the one before. Defaults to true."),
        diff_threshold_percent: s.number("The smallest change in percent that can send an alert. Defaults to 0.5.", {
          minimum: 0,
          maximum: 100,
        }),
        alert_enabled: s.boolean(
          "Send change alerts, by default to the email address of the account. Defaults to true.",
        ),
        alert_min_level: s.stringEnum(
          "The smallest change that sends an alert: minor (any over the threshold), moderate (from 5 percent), major (from 20 percent) or none. Defaults to moderate.",
          ["minor", "moderate", "major", "none"],
        ),
      },
      ["url"],
      "The URL and how to capture it.",
    ),
    outputSchema: monitorSchema,
    followUpActions: [`${service}.list_snapshots`],
  }),
  defineProviderAction(service, {
    name: "trigger_snapshot",
    operationType: "write",
    description:
      "Capture the URL of a monitor now, outside its schedule. Then call get_snapshot with the returned snapshot_id until its status is completed or failed.",
    inputSchema: s.actionInput({ monitor_id: monitorId }, ["monitor_id"], "The monitor to capture."),
    outputSchema: s.looseRequiredObject(
      "The queued capture.",
      {
        snapshot_id: s.string("The ID of the new snapshot."),
        message: s.string("The answer of the API."),
      },
      { optional: ["message"] },
    ),
    followUpActions: [`${service}.get_snapshot`],
    asyncLifecycle: {
      startActionId: `${service}.trigger_snapshot`,
      statusActionId: `${service}.get_snapshot`,
    },
  }),
  defineProviderAction(service, {
    name: "list_snapshots",
    operationType: "read",
    description:
      "List the dated captures of a monitor, newest first. To find what a page looked like on a date, pass captured_before with the end of that day, status completed and per_page 1, and tell the user the captured_at of the result.",
    inputSchema: s.actionInput(
      {
        monitor_id: monitorId,
        captured_after: isoTime("Return only captures after this ISO 8601 date or time."),
        captured_before: isoTime(
          "Return only captures before this ISO 8601 date or time. Give a time, such as 2026-12-01T23:59:59Z, to include that day.",
        ),
        status: s.stringEnum("Return only captures with this status.", [
          "completed",
          "failed",
          "pending",
          "processing",
        ]),
        order: s.stringEnum("desc for the newest first or asc for the oldest first. Defaults to desc.", [
          "desc",
          "asc",
        ]),
        per_page: perPage,
        page,
      },
      ["monitor_id"],
      "The monitor, filters and paging.",
    ),
    outputSchema: listOutput("A page of captures.", snapshotSchema),
  }),
  defineProviderAction(service, {
    name: "get_snapshot",
    operationType: "read",
    description:
      "Get one capture with its status and time. Use it to wait for a capture that trigger_snapshot started.",
    inputSchema: s.actionInput({ snapshot_id: snapshotId }, ["snapshot_id"], "The capture to read."),
    outputSchema: snapshotSchema,
  }),
  defineProviderAction(service, {
    name: "download_snapshot",
    operationType: "read",
    description:
      "Download a completed capture as a file: the screenshot of the visible part, or a PDF of the capture with a cover page that holds the capture details and a SHA-256 hash.",
    inputSchema: s.actionInput(
      {
        snapshot_id: snapshotId,
        format: s.stringEnum("The file to download. Defaults to screenshot.", ["screenshot", "pdf"]),
      },
      ["snapshot_id"],
      "The capture and the file.",
    ),
    outputSchema: s.actionOutput(
      {
        file: s.requiredObject("The capture stored in the local transit file API.", {
          fileId: s.nonEmptyString("The transit file ID, usable as a transit file input of later actions."),
          name: s.string("The file name."),
          mimeType: s.string("The file MIME type, such as image/jpeg or application/pdf."),
          sizeBytes: s.nonNegativeInteger("The file size in bytes."),
          downloadUrl: s.string("The transit download URL."),
        }),
      },
      "The downloaded file.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_diffs",
    operationType: "read",
    description:
      "List the visual changes between the captures of a monitor, newest first, with the changed share of the page.",
    inputSchema: s.actionInput(
      {
        monitor_id: monitorId,
        is_significant: s.boolean("Return only changes over the alert threshold (true) or under it (false)."),
        min_change_percent: s.number("Return only changes of at least this percent.", { minimum: 0, maximum: 100 }),
        created_after: isoTime("Return only changes found after this date."),
        created_before: isoTime("Return only changes found before this date."),
        per_page: perPage,
        page,
      },
      ["monitor_id"],
      "The monitor, filters and paging.",
    ),
    outputSchema: listOutput(
      "A page of changes.",
      s.looseRequiredObject(
        "A comparison of two captures.",
        {
          id: s.integer("The ID of the comparison."),
          monitor_id: s.integer("The monitor ID."),
          change_percent: s.string('The changed share of the page in percent, as a decimal string such as "12.5000".'),
          is_significant: s.boolean("Whether the change is over the alert threshold."),
          diff_image_url: s.nullableString("A temporary link to a picture with the changes marked in red."),
          snapshot_before: snapshotReference("The earlier capture."),
          snapshot_after: snapshotReference("The later capture."),
          created_at: s.string("The time of the comparison in ISO 8601 format."),
        },
        { optional: ["monitor_id", "diff_image_url", "snapshot_before", "snapshot_after", "created_at"] },
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "get_usage",
    operationType: "read",
    description: "Get the number of monitored URLs in use and left in the plan. Check it before adding many URLs.",
    inputSchema: s.actionInput({}, [], "No input is needed."),
    outputSchema: s.looseRequiredObject(
      "The use of the plan.",
      {
        monitors: usageCount("The monitored URLs."),
        api_keys: usageCount("The API keys."),
        snapshots_today: s.integer("The captures made today."),
      },
      { optional: ["api_keys", "snapshots_today"] },
    ),
  }),
];
