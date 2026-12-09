import type { ProviderActionDefinition } from "../../core/provider-definition.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "cloudbrowser";

const browserStatusSchema = s.stringEnum("The current Cloudbrowser lifecycle state of the browser.", [
  "starting",
  "running",
  "pausing",
  "paused",
  "resuming",
  "restarting",
  "failed",
  "deleting",
]);

const browserTypeSchema = s.stringEnum("The browser product backing the Cloudbrowser browser.", [
  "chrome",
  "edge",
  "chromium",
  "brave",
]);

const browserPauseReasonSchema = s.nullable(
  s.stringEnum("The recorded reason for the most recent pause, or null when unknown.", [
    "user",
    "free_allowance_exhausted",
    "free_daily_allowance_exhausted",
    "starter_allowance_exhausted",
    "payment_required",
    "concurrency_limit",
    "upstream",
    "created_paused",
    "idle",
  ]),
);

const cloudbrowserBrowserSchema = s.object(
  "A Cloudbrowser workspace browser inventory record.",
  {
    id: s.nonEmptyString("The Cloudbrowser workspace browser identifier."),
    name: s.string("The browser name shown in the workspace."),
    status: browserStatusSchema,
    browserType: browserTypeSchema,
    createdAt: s.dateTime("When the browser was created."),
    updatedAt: s.dateTime("When the browser was last updated."),
    parentId: s.nullableString("The parent browser identifier when the browser was forked."),
    runtimeGeneration: s.integer("The runtime generation counter for the browser."),
    error: s.nullableString("The last lifecycle error recorded for the browser, or null when there is none."),
    pauseReason: browserPauseReasonSchema,
  },
  {
    optional: ["browserType", "createdAt", "updatedAt", "parentId", "runtimeGeneration", "error", "pauseReason"],
  },
);

const listBrowsersInputSchema = s.actionInput(
  {
    cursor: s.nonEmptyString("The opaque cursor returned by the previous page."),
    limit: s.integer("The maximum number of browsers to return per page.", {
      minimum: 1,
      maximum: 100,
      default: 20,
    }),
  },
  [],
  "The optional cursor and page size for listing Cloudbrowser workspace browsers.",
);

const getBrowserInputSchema = s.actionInput(
  {
    browserId: s.nonEmptyString("The Cloudbrowser workspace browser identifier."),
  },
  ["browserId"],
  "The input payload for reading one Cloudbrowser workspace browser.",
);

const cloudbrowserUsageSchema = s.actionOutput(
  {
    plan: s.stringEnum("The current Cloudbrowser plan for the workspace.", ["free", "starter", "basic", "pro"]),
    runningBrowsers: s.nonNegativeInteger(
      "The running or reserved browser slots, including pending or uncertain operations.",
    ),
    activeBrowsers: s.nonNegativeInteger("The browsers currently running in the workspace."),
    concurrencyLimit: s.nonNegativeInteger("The maximum number of concurrently running browsers."),
    includedSeconds: s.nonNegativeInteger("The browser seconds included in the current plan period."),
    usedSeconds: s.nonNegativeInteger("The browser seconds used in the current plan period."),
    remainingSeconds: s.nonNegativeInteger("The remaining standard plan allowance in seconds."),
  },
  "The current Cloudbrowser workspace usage and plan limits.",
);

export const cloudbrowserActions: ProviderActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_browsers",
    operationType: "read",
    description: "List the Cloudbrowser workspace browsers visible to the current API token.",
    inputSchema: listBrowsersInputSchema,
    outputSchema: s.actionOutput(
      {
        items: s.array("The Cloudbrowser browsers returned for this page.", cloudbrowserBrowserSchema),
        nextCursor: s.nullableString("The opaque cursor for the next page, or null at the end."),
      },
      "A cursor-paginated list of Cloudbrowser workspace browsers.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_browser",
    operationType: "read",
    description: "Get one Cloudbrowser workspace browser and its current lifecycle state by browser identifier.",
    inputSchema: getBrowserInputSchema,
    outputSchema: s.actionOutput(
      {
        browser: cloudbrowserBrowserSchema,
      },
      "The requested Cloudbrowser workspace browser.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_usage",
    operationType: "read",
    description: "Get the current Cloudbrowser plan, running browser count, concurrency limit, and time usage.",
    inputSchema: s.actionInput({}, [], "This action does not require any input."),
    outputSchema: cloudbrowserUsageSchema,
  }),
];
