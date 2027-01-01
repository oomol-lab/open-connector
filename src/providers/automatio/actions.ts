import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "automatio";

const taskLifecycle = {
  startActionId: "automatio.start_task",
  statusActionId: "automatio.get_task",
  cancelActionId: "automatio.cancel_task",
};

const pageUrl = (description: string) => s.string({ format: "uri", pattern: "^https?://", description });
const languageCode = (description: string) => s.string(description, { pattern: "^[A-Za-z]{2}$" });
const jobId = s.nonWhitespaceString("The jobId returned by start_task.", { maxLength: 200 });
const taskStatus = s.stringEnum("The state of the task.", [
  "running",
  "awaiting_input",
  "completed",
  "failed",
  "cancelled",
]);

/** Every tool answers with the same envelope: what it found, and what the call cost. */
const toolOutput = (description: string, data: JsonSchema) =>
  s.looseRequiredObject(description, {
    success: s.boolean("Whether the call worked."),
    data,
    automatio: s.looseRequiredObject("The cost of the call.", {
      credits_charged: s.number("The credits this call spent."),
    }),
  });

const taskProperties: Record<string, JsonSchema> = {
  jobId: s.string("The task ID."),
  status: taskStatus,
  result: s.nullableString("The answer of the agent once the task has ended, otherwise null."),
  stoppedEarly: s.nullableString(
    "Why a completed task ended before the agent was done: credit_limit, account_credits, step_limit, access_ended or answer_cut_off. Null when it ended by itself.",
  ),
  creditsSpent: s.number(
    "The credits the conversation has spent so far. This is a running total, not the cost of one poll.",
  ),
  budget: s.nullable(
    s.looseRequiredObject("The credit limit of the conversation.", {
      capCredits: s.number("The most the conversation may spend, in credits."),
      reached: s.boolean("Whether the conversation has spent that much."),
    }),
  ),
  model: s.string("The model the task runs on."),
  awaitingInput: s.looseRequiredObject(
    "What the agent asks for while status is awaiting_input.",
    {
      kind: s.string("Whether it is a question, a plan to agree to, or an approval."),
      tool: s.string("The tool that asks."),
      input: s.unknown("The question or the plan. Null for an approval."),
      approval: s.looseObject("For an approval: what would happen."),
    },
    { optional: ["kind", "tool", "input", "approval"] },
  ),
  resultWithheld: s.string("Why the result is not returned here. The owner of the key reads it in Automatio."),
};
const optionalTaskProperties = ["result", "stoppedEarly", "budget", "model", "awaitingInput", "resultWithheld"];

export const automatioActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "search_web",
    operationType: "read",
    description:
      "Search the web and return titles, addresses and short previews. Use read_page to get the text of a result. Costs 1 credit.",
    inputSchema: s.actionInput(
      {
        query: s.nonWhitespaceString("The words to search for."),
        country: languageCode(
          "A two-letter ISO country code, such as de, for local searches. Omit it for general topics.",
        ),
        language: languageCode("A two-letter ISO language code, such as de, for the language of the results."),
        location: s.nonWhitespaceString("A place for local searches, such as Belgrade, Serbia."),
      },
      ["query"],
      "What to search for.",
    ),
    outputSchema: toolOutput(
      "The search results.",
      s.looseRequiredObject("What was found.", {
        total_results: s.nonNegativeInteger("The number of results returned."),
        results: s.array(
          "The results, best first.",
          s.looseRequiredObject(
            "One result.",
            {
              title: s.string("The title of the page."),
              url: s.string("The address of the page."),
              description: s.string("A short preview of the page."),
              date: s.string("The date of the page, when the search result has one."),
            },
            { optional: ["date"] },
          ),
        ),
      }),
    ),
  }),
  defineProviderAction(service, {
    name: "read_page",
    operationType: "read",
    description: "Read the main content of a public web page as Markdown. Costs 1 credit.",
    inputSchema: s.actionInput(
      { url: pageUrl("The public http or https address of the page.") },
      ["url"],
      "The page to read.",
    ),
    outputSchema: toolOutput(
      "The text of the page.",
      s.looseRequiredObject(
        "The page.",
        {
          url: s.string("The address that was read."),
          title: s.string("The title of the page."),
          content: s.string("The main content of the page as Markdown."),
          length: s.nonNegativeInteger("The number of characters in the whole text."),
          truncated: s.boolean("Whether content was cut because the page is over about 1.4 million characters."),
        },
        { optional: ["title", "length", "truncated"] },
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "take_screenshot",
    operationType: "write",
    description:
      "Capture a public web page as an image and return a link to it. The link stops working at expiresAt. Costs 2 credits.",
    inputSchema: s.actionInput(
      {
        url: pageUrl("The public http or https address of the page to capture."),
        device: s.stringEnum(
          "The screen to use: desktop is 1920x1080, tablet 820x1180 and mobile 390x844. Defaults to desktop. viewport wins over it.",
          ["desktop", "tablet", "mobile"],
        ),
        viewport: s.requiredObject("An exact screen size, instead of device.", {
          width: s.integer("The width in pixels.", { minimum: 320, maximum: 3840 }),
          height: s.integer("The height in pixels.", { minimum: 240, maximum: 2160 }),
        }),
        fullPage: s.boolean("Capture the whole scrollable page instead of the visible part. Defaults to false."),
        darkMode: s.boolean("Ask the page for its dark color scheme. Defaults to false."),
        hideSelectors: s.stringArray("CSS selectors of elements to hide, such as a cookie banner.", {
          minItems: 1,
          itemDescription: "A CSS selector.",
        }),
        waitForSelector: s.nonWhitespaceString(
          "A CSS selector to wait for before the capture. It is ignored when the element never appears.",
        ),
        timeout: s.integer("Seconds to wait for the page before giving up. Defaults to 15.", {
          minimum: 1,
          maximum: 180,
        }),
      },
      ["url"],
      "The page to capture and how to show it.",
    ),
    outputSchema: toolOutput(
      "The captured page.",
      s.looseRequiredObject(
        "The image and the page it shows.",
        {
          screenshotUrl: s.string("The link to the image."),
          url: s.string("The address of the page."),
          title: s.string("The title of the page."),
          expiresAt: s.string("The time at which the link stops working, in ISO 8601."),
        },
        { optional: ["title", "expiresAt"] },
      ),
    ),
  }),
  defineProviderAction(service, {
    name: "start_task",
    operationType: "write",
    description:
      "Hand a task in plain words to the Automatio agent and return its jobId at once. The agent works in the background for seconds to many minutes; poll get_task for the answer. It can spend credits up to the limit set on the key for one task.",
    inputSchema: s.actionInput(
      {
        goal: s.nonWhitespaceString("What the agent should do, in plain words.", { maxLength: 25_000 }),
        idempotencyKey: s.nonWhitespaceString(
          "A value of your own for this task, such as a UUID. Sending the same value again returns the same task and never starts a second one, so repeat it after a timeout.",
        ),
        conversationId: s.nonWhitespaceString("The jobId of an earlier task, to continue its conversation."),
        model: s.nonWhitespaceString(
          "A model ID from https://automatio.ai/api/v1/catalog. Defaults to the model of the key owner.",
        ),
      },
      ["goal", "idempotencyKey"],
      "The task.",
    ),
    outputSchema: s.looseRequiredObject(
      "The started task.",
      {
        jobId: s.string("The task ID for get_task and cancel_task."),
        status: taskStatus,
        conversationId: s.string("Send it with a later goal to continue this conversation."),
        model: s.string("The model the task runs on."),
        runBudgetCredits: s.number("The most this conversation may spend, in credits."),
      },
      { optional: ["conversationId", "model", "runBudgetCredits"] },
    ),
    followUpActions: ["automatio.get_task", "automatio.cancel_task"],
    asyncLifecycle: taskLifecycle,
  }),
  defineProviderAction(service, {
    name: "get_task",
    operationType: "read",
    description:
      "Read the state of a task and, once it has ended, the answer of the agent. Poll every 3 to 5 seconds while status is running. Free.",
    inputSchema: s.actionInput({ jobId }, ["jobId"], "The task to read."),
    outputSchema: s.looseRequiredObject("The task as it is now.", taskProperties, {
      optional: optionalTaskProperties,
    }),
    asyncLifecycle: taskLifecycle,
  }),
  defineProviderAction(service, {
    name: "cancel_task",
    operationType: "write",
    description: "Stop a running task. Credits it has already spent are not returned.",
    inputSchema: s.actionInput({ jobId }, ["jobId"], "The task to stop."),
    outputSchema: s.looseRequiredObject(
      "The task after the call.",
      {
        ...taskProperties,
        cancelled: s.boolean("Whether the task is cancelled. False when it had already ended by itself."),
      },
      { optional: optionalTaskProperties },
    ),
    asyncLifecycle: taskLifecycle,
  }),
  defineProviderAction(service, {
    name: "get_key_info",
    operationType: "read",
    description: "Read what the connected key may use, its budget, and whether its account has credits. Free.",
    inputSchema: s.actionInput({}, [], "No input."),
    outputSchema: s.looseRequiredObject(
      "The connected key.",
      {
        key: s.looseRequiredObject("The key.", {
          id: s.string("The key ID."),
          name: s.nullableString("The name its owner gave it."),
          prefix: s.nullableString("The first characters of the key."),
        }),
        capabilities: s.looseRequiredObject("What the key may use.", {
          agent: s.looseRequiredObject("Whether the key may run tasks.", {
            granted: s.boolean("Whether start_task is allowed."),
            runBudgetCredits: s.nullableInteger("The most one task may spend. Null when the key may not run tasks."),
            canStart: s.nullableBoolean(
              "Whether a task would be accepted now, by the limits of the key and the credits of the account.",
            ),
            refusal: s.nullable(
              s.looseObject("Why a task would be refused when canStart is false.", {
                code: s.string("The reason as a fixed word, such as account_credits."),
                error: s.string("The reason in a sentence."),
              }),
            ),
          }),
        }),
        limits: s.looseRequiredObject(
          "The limits of the key and what it has spent, in credits.",
          {
            rateLimitPerMinute: s.integer("The requests a minute at which the key is stopped."),
            budgetCredits: s.nullableNumber("The total budget of the key. Null when it has none."),
            spentCredits: s.nullableNumber("What the key has spent in total."),
            remainingCredits: s.nullableNumber("What is left of the total budget."),
            dailyCreditLimit: s.nullableNumber("The daily budget of the key. Null when it has none."),
            remainingToday: s.nullableNumber("What is left of the daily budget."),
          },
          { optional: ["budgetCredits", "spentCredits", "remainingCredits", "dailyCreditLimit", "remainingToday"] },
        ),
        account: s.looseRequiredObject("The account that owns the key.", {
          hasCredits: s.nullableBoolean("Whether the account has credits."),
          canStartTask: s.nullableBoolean("Whether the account has the credits a task needs to start."),
        }),
      },
      { optional: ["account"] },
    ),
  }),
];
