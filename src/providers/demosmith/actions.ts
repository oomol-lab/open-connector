import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "demosmith";

// Demosmith documents this permission for listing and managing webhook endpoints and their deliveries.
const webhooksManageScope = ["webhooks:manage"];

const demoStatuses = ["queued", "in_progress", "input_required", "completed", "failed", "canceled"];
const webhookEventTypes = [
  "demo.queued",
  "demo.started",
  "demo.progress",
  "demo.input_required",
  "demo.completed",
  "demo.failed",
  "demo.canceled",
  "*",
];

const demoIdSchema = s.uuid("The Demosmith demo ID.");
const endpointIdSchema = s.uuid("The Demosmith webhook endpoint ID.");

const siteUrlSchema = s.string("The URL of the web product to record, where the demo starts.", {
  format: "uri",
  maxLength: 2048,
});

const taskSchema = s.string(
  'What the demo should show, in plain words. The narration is written from this text, so keep wording you do not want spoken out of it. Exact voiceover lines can be scripted per step with Say: "...".',
  { minLength: 5, maxLength: 8000 },
);

const checkIdSchema = s.nonEmptyString(
  "The check_id from an earlier check or needs_answers result. It is valid for 1 hour and lets the request skip reading the task again.",
);

const answersSchema = s.array(
  "Answers to the questions returned with a check_id.",
  s.object(
    "One answer to a Demosmith question.",
    {
      question_id: s.nonEmptyString("The question ID, such as q1."),
      choice_id: s.nonEmptyString(
        "The chosen choice ID, such as a or b. Login questions also accept later, which makes the recorder ask for the login when it reaches the sign-in page.",
      ),
      fields: s.record("Values for the fields a choice asks for, keyed by field name.", s.string()),
    },
    { optional: ["fields"] },
  ),
);

const siteLoginSchema = s.object(
  "A login for the recorded site. Demosmith encrypts it on arrival, uses it only for the recording, and never returns it.",
  {
    username: s.nonEmptyString("The username or email to sign in with.", { maxLength: 320 }),
    password: s.nonEmptyString("The password to sign in with.", { maxLength: 512 }),
  },
);

const demoRequestProperties: Record<string, JsonSchema> = {
  url: siteUrlSchema,
  task: taskSchema,
  check_id: checkIdSchema,
  answers: answersSchema,
  site_login: siteLoginSchema,
};

const inputRequestSchema = s.looseObject("A question the recorder is waiting on while the demo is input_required.", {
  id: s.uuid("The input request ID, used as request_id when answering."),
  kind: s.stringEnum("What the recorder is asking for.", ["login", "verification_code", "question", "confirmation"]),
  question: s.string("The question shown to whoever answers."),
  suggestions: s.array("Suggested answers, when the recorder has any.", s.string()),
  expires_at: s.dateTime("When the request expires. Without an answer the recorder continues if it can."),
  answer_url: s.url("The demo page in the Demosmith app, where a person can answer securely."),
});

const videoSchema = s.looseObject(
  "The finished video. Every link expires after 2 hours; get the demo again for fresh links.",
  {
    url: s.url("A link that plays the video in a browser or as a video source."),
    download_url: s.url("A link that downloads the video as an MP4 file."),
    expires_at: s.dateTime("When the links expire."),
    duration_seconds: s.nullableNumber("The video length in seconds."),
    thumbnail_url: s.nullable(s.url("A thumbnail image link.")),
  },
);

const demoSchema = s.looseObject(
  "A Demosmith demo and its current progress.",
  {
    id: s.uuid("The demo ID."),
    object: s.literal("demo", { description: "The object type." }),
    status: s.stringEnum(
      "The demo status. input_required means the recorder is waiting for an answer. A demo being edited in the app stays completed with its current video.",
      demoStatuses,
    ),
    stage: s.nullable(
      s.stringEnum("The current stage while in progress.", [
        "recording",
        "analyzing",
        "narrating",
        "editing",
        "rendering",
      ]),
    ),
    progress: s.looseObject("Progress of the current run.", {
      percent: s.number("Completion percentage."),
      eta_seconds: s.nullableInteger("Estimated seconds until the demo finishes."),
    }),
    queue: s.nullable(
      s.looseObject("Queue position while the demo waits for a recording slot.", {
        position: s.nullableInteger("The demo's position in the queue."),
        total: s.nullableInteger("The number of demos in the queue."),
      }),
    ),
    url: s.url("The URL the demo was recorded from."),
    task: s.string("The task the demo was created with."),
    language: s.nullableString("The narration language code."),
    input_request: s.nullable(inputRequestSchema),
    video: s.nullable(videoSchema),
    failure: s.nullable(
      s.looseObject("Why the demo failed.", {
        message: s.string("A description of the failure."),
      }),
    ),
    app_url: s.url("The demo page in the Demosmith app."),
    source: s.stringEnum("Where the demo was created.", ["api", "mcp", "web"]),
    metadata: s.record("Caller-supplied values stored with the demo.", s.string()),
    check_again_in_seconds: s.integer(
      "Seconds to wait before polling again: about 15 while queued, 30 while recording or waiting for an answer, then 30 to 90. It is 0 once the demo has finished.",
    ),
    created_at: s.dateTime("When the demo was created."),
    updated_at: s.dateTime("When the demo last changed."),
    finished_at: s.nullable(s.dateTime("When the demo finished.")),
  },
  { required: ["id", "object", "status"] },
);

const choiceSchema = s.looseObject("One possible answer to a question.", {
  id: s.string("The choice ID to send as choice_id, such as a, b, or later on a login question."),
  text: s.string("The choice text."),
  is_login: s.boolean("Whether choosing it means the site needs a login."),
  needs_input: s.boolean("Whether the choice needs extra values in fields."),
  input_prompt: s.nullableString("What to enter when the choice needs extra input."),
  fields: s.array(
    "The fields to fill in when choosing it.",
    s.looseObject("One field a choice asks for.", {
      name: s.string("The field name, used as the key in fields."),
      label: s.string("The field label."),
      type: s.string("The field input type."),
      required: s.boolean("Whether the field is required."),
    }),
  ),
});

const checkResultSchema = s.looseObject("The result of reading a demo task.", {
  status: s.stringEnum(
    "ready means the task can be recorded, needs_answers means the questions must be answered first, and not_feasible means the task must be changed.",
    ["ready", "needs_answers", "not_feasible"],
  ),
  check_id: s.string("Send this back with answers, or with create_demo. Valid for 1 hour."),
  questions: s.array(
    "Questions to answer before the demo can be created.",
    s.looseObject("One question about the task.", {
      id: s.string("The question ID to send as question_id."),
      question: s.string("The question text."),
      reason: s.nullableString("Why Demosmith is asking."),
      required: s.boolean("Whether an answer is required."),
      kind: s.stringEnum("The question kind.", ["choice", "login"]),
      choices: s.array("The choices to answer with.", choiceSchema),
    }),
  ),
  warnings: s.array(
    "Problems Demosmith found in the task.",
    s.looseObject("One warning about the task.", {
      code: s.string("The warning code."),
      message: s.string("The warning text."),
      suggestion: s.nullableString("A suggested fix."),
    }),
  ),
  estimate: s.nullable(
    s.looseObject("An estimate for the recording.", {
      recording_seconds: s.integer("The estimated recording length in seconds."),
    }),
  ),
  message: s.nullableString("A message about the result, such as why the task is not feasible."),
});

const webhookEndpointSchema = s.looseObject("A Demosmith webhook endpoint.", {
  id: s.uuid("The webhook endpoint ID."),
  url: s.url("The URL that receives signed events."),
  description: s.string("The endpoint description."),
  events: s.array("The event types the endpoint receives.", s.stringEnum("An event type.", webhookEventTypes)),
  enabled: s.boolean("Whether the endpoint receives events."),
  disabled_at: s.nullable(s.dateTime("When the endpoint was turned off.")),
  disabled_reason: s.nullableString("Why the endpoint was turned off."),
  consecutive_failures: s.integer("Failed deliveries in a row."),
  last_success_at: s.nullable(s.dateTime("When a delivery last succeeded.")),
  last_failure_at: s.nullable(s.dateTime("When a delivery last failed.")),
  created_at: s.dateTime("When the endpoint was created."),
});

const webhookDeliveryProperties: Record<string, JsonSchema> = {
  id: s.uuid("The delivery ID."),
  event_id: s.string("The event ID, equal to the webhook-id header and stable across retries."),
  event_type: s.string("The event type, such as demo.completed."),
  demo_id: s.nullable(s.uuid("The demo the event is about.")),
  status: s.stringEnum("The delivery status.", ["pending", "succeeded", "failed", "abandoned"]),
  attempts: s.integer("How many times delivery was attempted."),
  last_status_code: s.nullableInteger("The HTTP status of the last attempt."),
  last_error: s.nullableString("The error of the last attempt."),
  last_duration_ms: s.nullableInteger("How long the last attempt took, in milliseconds."),
  next_attempt_at: s.nullable(s.dateTime("When the next retry is due.")),
  created_at: s.dateTime("When the delivery was created."),
  delivered_at: s.nullable(s.dateTime("When the delivery succeeded.")),
};

const webhookDeliverySchema = s.looseObject("One webhook event delivery.", webhookDeliveryProperties);

const demoDeliverySchema = s.looseObject("One delivery of a demo's webhook event.", {
  ...webhookDeliveryProperties,
  target: s.stringEnum(
    "Where the event went: a webhook endpoint, the demo's callback_url, or an endpoint deleted since.",
    ["endpoint", "callback_url", "deleted_endpoint"],
  ),
  endpoint_id: s.nullable(s.uuid("The webhook endpoint the event went to.")),
});

const webhookEndpointInputProperties: Record<string, JsonSchema> = {
  url: s.string("The HTTPS URL that receives signed events.", { format: "uri" }),
  events: s.array(
    "The event types to send. Defaults to every event except demo.progress; * means all events.",
    s.stringEnum("An event type.", webhookEventTypes),
    { minItems: 1, uniqueItems: true },
  ),
  description: s.string("A description of the endpoint.", { maxLength: 200 }),
  enabled: s.boolean("Whether the endpoint receives events. Set false to pause it."),
};

export const demosmithActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description:
      "Get who the API key belongs to and what the plan has left, such as remaining AI minutes. Useful before creating several demos.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.unknownObject("The account and plan usage returned by Demosmith."),
  }),
  defineProviderAction(service, {
    name: "list_demo_options",
    operationType: "read",
    description: "List the languages, voices, tones, background music tracks and resolutions accepted by create_demo.",
    inputSchema: s.object(
      "Filters for the options.",
      {
        language: s.nonEmptyString("Only return voices that speak this language code, such as en-US."),
      },
      { optional: ["language"] },
    ),
    outputSchema: s.unknownObject("The languages, voices, tones, music tracks and resolutions returned by Demosmith."),
  }),
  defineProviderAction(service, {
    name: "check_demo_prompt",
    operationType: "read",
    description:
      "Check a URL and task before creating a demo. It is free and creates nothing. Returns ready, needs_answers with questions, or not_feasible. Answer the questions by calling it again with check_id and answers, then pass check_id to create_demo.",
    followUpActions: ["demosmith.create_demo"],
    inputSchema: s.object("The demo task to check.", demoRequestProperties, {
      optional: ["check_id", "answers", "site_login"],
    }),
    outputSchema: checkResultSchema,
  }),
  defineProviderAction(service, {
    name: "create_demo",
    operationType: "write",
    description:
      "Create and start a narrated demo video of a web product. Returns at once with status queued; the video usually takes 5 to 20 minutes, longer for long demos. The finished length uses the plan's AI minutes. The workspace Brand Kit is applied automatically. Fails with needs_answers or not_feasible when the task is unclear; run check_demo_prompt first to resolve that for free.",
    followUpActions: ["demosmith.wait_for_demo", "demosmith.get_demo"],
    asyncLifecycle: {
      startActionId: "demosmith.create_demo",
      statusActionId: "demosmith.get_demo",
      cancelActionId: "demosmith.cancel_demo",
    },
    inputSchema: s.object(
      "The demo to create.",
      {
        ...demoRequestProperties,
        language: s.nonEmptyString("The narration language code from list_demo_options. Defaults to en-US."),
        voice: s.nonEmptyString("A voice name from list_demo_options. Defaults to Jessica."),
        tone: s.stringEnum("The narration tone. Defaults to conversational.", [
          "conversational",
          "professional",
          "casual",
          "friendly",
          "authoritative",
        ]),
        subtitles: s.boolean("Whether to burn in captions. Defaults to true."),
        background_music: s.nullableString("A music track from list_demo_options, or null for none. Defaults to none."),
        resolution: s.stringEnum("The video resolution. Defaults to 1080p; 2k depends on the plan.", ["1080p", "2k"]),
        callback_url: s.string("An HTTPS URL that receives this demo's signed webhook events, except demo.progress.", {
          format: "uri",
        }),
        metadata: s.object(
          "Your own string values, returned on the demo and in webhook payloads.",
          {},
          { additionalProperties: s.string({ maxLength: 500 }), maxProperties: 20 },
        ),
        idempotency_key: s.nonEmptyString(
          "A key that makes retries safe: sending the same key again returns the earlier demo instead of creating another.",
          { maxLength: 100 },
        ),
      },
      { required: ["url", "task"] },
    ),
    outputSchema: demoSchema,
  }),
  defineProviderAction(service, {
    name: "get_demo",
    operationType: "read",
    description:
      "Get a demo's status, progress, any pending question and, once completed, fresh video links that expire after 2 hours.",
    followUpActions: ["demosmith.wait_for_demo", "demosmith.answer_demo_question"],
    inputSchema: s.requiredObject("The demo to get.", { demo_id: demoIdSchema }),
    outputSchema: demoSchema,
  }),
  defineProviderAction(service, {
    name: "wait_for_demo",
    operationType: "read",
    description:
      "Poll a demo until it completes, fails, is canceled or needs an answer, or until the timeout. Polls at the pace Demosmith asks for. A whole demo usually takes longer than one call can wait, so call it again while timed_out is true.",
    followUpActions: ["demosmith.answer_demo_question", "demosmith.get_demo"],
    inputSchema: s.object(
      "The demo to wait for.",
      {
        demo_id: demoIdSchema,
        timeout_seconds: s.integer("How long to wait before returning the current state. Defaults to 120.", {
          minimum: 0,
          maximum: 600,
        }),
      },
      { optional: ["timeout_seconds"] },
    ),
    outputSchema: s.actionOutput(
      {
        demo: demoSchema,
        timed_out: s.boolean("Whether the wait ended at the timeout while the demo was still running."),
      },
      "The demo when the wait ended.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_demos",
    operationType: "read",
    description: "List the organization's demos, newest first.",
    inputSchema: s.object(
      "Filters and paging for the demo list.",
      {
        status: s.stringEnum("Only return demos with this status.", demoStatuses),
        source: s.stringEnum("Only return demos created from this source.", ["api", "mcp", "web"]),
        page: s.positiveInteger("The page number, starting at 1."),
        page_size: s.integer("Demos per page. Defaults to 30.", { minimum: 1, maximum: 100 }),
      },
      { optional: ["status", "source", "page", "page_size"] },
    ),
    outputSchema: s.looseObject(
      "One page of demos.",
      {
        count: s.integer("The total number of matching demos."),
        next: s.nullableString("The next page link, or null on the last page. Request page + 1 to continue."),
        previous: s.nullableString("The previous page link, or null on the first page."),
        results: s.array("The demos on this page.", demoSchema),
      },
      { required: ["results"] },
    ),
  }),
  defineProviderAction(service, {
    name: "cancel_demo",
    operationType: "destructive",
    description: "Cancel a demo that has not finished yet.",
    inputSchema: s.requiredObject("The demo to cancel.", { demo_id: demoIdSchema }),
    outputSchema: demoSchema,
  }),
  defineProviderAction(service, {
    name: "answer_demo_question",
    operationType: "write",
    description:
      "Answer the question a demo is waiting on (status input_required), using demo.input_request.id as request_id. Answers are single use. For login and verification_code requests, prefer sending a person the input_request.answer_url so the secret is typed into Demosmith directly.",
    followUpActions: ["demosmith.wait_for_demo"],
    inputSchema: s.requiredObject("The answer to send.", {
      demo_id: demoIdSchema,
      request_id: s.uuid("The input request ID from demo.input_request.id."),
      value: s.nonEmptyString("The answer.", { maxLength: 2000 }),
    }),
    outputSchema: s.looseObject(
      "Whether the answer was accepted, and the demo after it.",
      {
        accepted: s.boolean("Whether Demosmith accepted the answer."),
        demo: demoSchema,
      },
      { required: ["accepted", "demo"] },
    ),
  }),
  defineProviderAction(service, {
    name: "list_demo_deliveries",
    operationType: "read",
    description:
      "List the last 100 webhook deliveries of one demo's events, to webhook endpoints and to its callback_url, newest first.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.requiredObject("The demo whose deliveries to list.", { demo_id: demoIdSchema }),
    outputSchema: s.actionOutput(
      { results: s.array("The deliveries, newest first.", demoDeliverySchema) },
      "The demo's webhook deliveries.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_webhooks",
    operationType: "read",
    description: "List the organization's webhook endpoints.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.actionOutput(
      { results: s.array("The webhook endpoints.", webhookEndpointSchema) },
      "The webhook endpoints.",
    ),
  }),
  defineProviderAction(service, {
    name: "create_webhook",
    operationType: "write",
    description:
      "Add a webhook endpoint that receives signed demo events. Events are signed with the organization's signing secret, which is shown only on the Developers page.",
    requiredScopes: webhooksManageScope,
    followUpActions: ["demosmith.test_webhook"],
    inputSchema: s.object("The webhook endpoint to add.", webhookEndpointInputProperties, { required: ["url"] }),
    outputSchema: webhookEndpointSchema,
  }),
  defineProviderAction(service, {
    name: "get_webhook",
    operationType: "read",
    description: "Get a webhook endpoint, including whether it was turned off after repeated failures.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.requiredObject("The webhook endpoint to get.", { endpoint_id: endpointIdSchema }),
    outputSchema: webhookEndpointSchema,
  }),
  defineProviderAction(service, {
    name: "update_webhook",
    operationType: "write",
    description: "Change a webhook endpoint's URL, events or description, or pause or turn it back on.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.object(
      "The webhook endpoint and the fields to change.",
      { endpoint_id: endpointIdSchema, ...webhookEndpointInputProperties },
      { required: ["endpoint_id"], minProperties: 2 },
    ),
    outputSchema: webhookEndpointSchema,
  }),
  defineProviderAction(service, {
    name: "delete_webhook",
    operationType: "destructive",
    description: "Delete a webhook endpoint. Its pending retries are dropped.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.requiredObject("The webhook endpoint to delete.", { endpoint_id: endpointIdSchema }),
    outputSchema: s.actionOutput(
      {
        deleted: s.boolean("Whether the endpoint was deleted."),
        endpoint_id: s.uuid("The deleted endpoint ID."),
      },
      "The deletion result.",
    ),
  }),
  defineProviderAction(service, {
    name: "test_webhook",
    operationType: "write",
    description: "Send a signed ping event to a webhook endpoint now and report how it answered.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.requiredObject("The webhook endpoint to test.", { endpoint_id: endpointIdSchema }),
    outputSchema: s.looseObject("The result of the test delivery.", {
      delivered: s.boolean("Whether the endpoint answered with a 2xx status."),
      status_code: s.nullableInteger("The HTTP status the endpoint answered with."),
      duration_ms: s.integer("How long the delivery took, in milliseconds."),
      error: s.nullableString("Why the delivery failed."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_webhook_deliveries",
    operationType: "read",
    description: "List the last 100 deliveries to a webhook endpoint, newest first.",
    requiredScopes: webhooksManageScope,
    inputSchema: s.requiredObject("The webhook endpoint whose deliveries to list.", { endpoint_id: endpointIdSchema }),
    outputSchema: s.actionOutput(
      { results: s.array("The deliveries, newest first.", webhookDeliverySchema) },
      "The webhook endpoint's deliveries.",
    ),
  }),
];
