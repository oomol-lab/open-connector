import type { TriggerKeySnapshot } from "../../triggers/common/types.ts";

import { s } from "../../core/json-schema.ts";
import { applicationSummaryOutput, lastOperationOutput } from "./actions.ts";

const applicationEvents = ["sync_succeeded", "sync_failed", "health_degraded", "became_healthy"];

export const snapshot: TriggerKeySnapshot & { readonly type: "poll" } = {
  key: "argocd.on_application_event",
  provider: "argocd",
  name: "on_application_event",
  displayName: "Application Event",
  description:
    "Polls Argo CD for applications that finished or failed a sync, became degraded, or became healthy. Reports the state it finds, so a change that is undone between two polls can be missed.",
  definitionVersion: 1,
  type: "poll",
  configInputs: [
    {
      handle: "eventTypes",
      description:
        "The events to report. Syncs include rollbacks but not dry runs. An application usually becomes healthy again after each deployment.",
      jsonSchema: s.array(s.stringEnum(applicationEvents), { minItems: 1, uniqueItems: true }),
      nullable: false,
      value: ["sync_failed", "health_degraded"],
    },
    {
      handle: "project",
      description: "Only report applications in this project. Leave empty for every application the token can see.",
      jsonSchema: s.nonEmptyString("The Argo CD project."),
      nullable: true,
    },
    {
      handle: "selector",
      description: "Only report applications matching this label selector, such as tier=web.",
      jsonSchema: s.nonEmptyString("The label selector."),
      nullable: true,
    },
  ],
  outputs: [
    {
      handle: "events",
      jsonSchema: s.array(
        s.actionOutput(
          {
            event: s.stringEnum("What happened.", applicationEvents),
            occurredAt: s.string("When Argo CD recorded it."),
            application: applicationSummaryOutput,
            lastOperation: lastOperationOutput,
          },
          "One application event. For a health event, lastOperation shows what was deployed before it.",
        ),
      ),
      nullable: false,
    },
  ],
};
