import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "cloudbrowser";

const browser = s.object(
  "A workspace browser's inventory metadata.",
  {
    id: s.nonEmptyString("Browser identifier."),
    name: s.string("Browser name."),
    status: s.stringEnum("Current lifecycle state.", [
      "starting",
      "running",
      "pausing",
      "paused",
      "resuming",
      "restarting",
      "failed",
      "deleting",
    ]),
    browserType: s.string("Chromium browser product."),
  },
  { required: ["id", "name", "status"] },
);

export const cloudbrowserActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_browsers",
    operationType: "read",
    description: "List workspace browsers and their current lifecycle states.",
    inputSchema: s.object("Optional pagination controls.", {
      cursor: s.string("Opaque cursor from a previous page."),
      limit: s.integer("Maximum number of browsers to return.", { minimum: 1, maximum: 100 }),
    }),
    outputSchema: s.object(
      "A page of browser inventory.",
      {
        items: s.array("Browsers in this page.", browser),
        nextCursor: s.nullableString("Cursor for the next page, or null if there is no next page."),
      },
      { required: ["items", "nextCursor"] },
    ),
  }),
  defineProviderAction(service, {
    name: "get_browser",
    operationType: "read",
    description: "Read the current lifecycle state of an existing workspace browser.",
    inputSchema: s.object(
      "Specify the browser to read.",
      {
        browserId: s.nonEmptyString("Browser ID returned by list_browsers."),
      },
      { required: ["browserId"] },
    ),
    outputSchema: browser,
  }),
  defineProviderAction(service, {
    name: "get_usage",
    operationType: "read",
    description: "Read workspace browser capacity and standard plan usage.",
    inputSchema: s.object("No input required.", {}),
    outputSchema: s.object("Workspace usage and capacity in seconds and browser slots.", {
      plan: s.string("Current plan."),
      activeBrowsers: s.integer("Browsers currently running."),
      runningBrowsers: s.integer("Running or reserved slots."),
      concurrencyLimit: s.integer("Maximum running or reserved browser slots."),
      includedSeconds: s.integer("Included time for the current period."),
      usedSeconds: s.integer("Consumed time for the current period."),
      remainingSeconds: s.integer("Remaining standard included time, excluding promotional credit."),
    }),
  }),
];
