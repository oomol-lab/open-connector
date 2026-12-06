import type { TriggerKeySnapshot } from "../../triggers/common/types.ts";

import { jsonSchema as s } from "../../core/json-schema.ts";

/** Event names follow Demosmith's webhook event types, mapped to the demo status that produces each one. */
export const demosmithDemoEventStatuses: Readonly<Record<string, string>> = {
  "demo.completed": "completed",
  "demo.failed": "failed",
  "demo.canceled": "canceled",
  "demo.input_required": "input_required",
};

export const demosmithDefaultDemoEvents: readonly string[] = ["demo.completed", "demo.failed"];

const eventSchema = s.object(
  {
    event: s.stringEnum(Object.keys(demosmithDemoEventStatuses), { description: "The demo event that occurred." }),
    demoId: s.string({ description: "The Demosmith demo ID." }),
    inputRequestId: s.nullableString(
      "For demo.input_required, the input request to answer with answer_demo_question; otherwise null.",
    ),
    demo: {
      type: "object",
      description: "The demo as Demosmith returned it. Video links expire after 2 hours; call get_demo for fresh ones.",
    },
  },
  { required: ["event", "demoId", "inputRequestId", "demo"], additionalProperties: false },
);

export const snapshot: TriggerKeySnapshot & { readonly type: "poll" } = {
  key: "demosmith.on_demo_event",
  provider: "demosmith",
  name: "on_demo_event",
  displayName: "Demo Event",
  description: "Polls Demosmith for demos that completed, failed, were canceled, or are waiting for an answer.",
  definitionVersion: 1,
  type: "poll",
  configInputs: [
    {
      handle: "eventTypes",
      description: "The demo events to report. Defaults to completed and failed demos.",
      jsonSchema: s.array(s.stringEnum(Object.keys(demosmithDemoEventStatuses)), { minItems: 1, uniqueItems: true }),
      nullable: false,
      value: [...demosmithDefaultDemoEvents],
    },
  ],
  outputs: [{ handle: "events", jsonSchema: s.array(eventSchema), nullable: false }],
};
