import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { emptyInput, idList, listOutput, rawOutput, stringList } from "./schemas.ts";
const templateFields = {
  subject: s.string("Email subject. Supports Apollo template variables."),
  bodyHtml: s.string("Email HTML body. Approved touches require a non-empty body."),
};
const createTouch = s.object(
  "An email variant. Multiple variants require A/B testing access.",
  {
    type: s.stringEnum("Email threading mode.", ["new_thread", "reply_to_thread"]),
    status: s.stringEnum("Review status; defaults to to_be_reviewed.", ["approved", "to_be_reviewed"]),
    includeSignature: s.boolean("Append the sending user's email signature."),
    emailerTemplate: s.object(
      "Template to create or update.",
      {
        id: s.string("Existing template ID; supplying it updates that template."),
        ...templateFields,
      },
      { required: [] },
    ),
    attachmentIds: stringList("Apollo attachment IDs."),
  },
  { required: [] },
);
const updateTouch = s.object(
  "An email variant to retain, update or add.",
  {
    id: s.string("Existing touch ID. Omit to create a touch."),
    status: s.stringEnum("Review status.", ["approved", "to_be_reviewed"]),
    attachmentIds: stringList("Apollo attachment IDs."),
    emailerTemplate: s.object("Email template content.", templateFields, { required: [] }),
    generationOptions: s.array(
      "AI email generation instructions.",
      s.object(
        "Generation option.",
        {
          type: s.string("Generation type, for example ai_full_email."),
          additionalPrompt: s.string("Additional generation instructions."),
          signals: stringList("Generation signals."),
          fieldName: s.string("AI field name."),
        },
        { required: [] },
      ),
    ),
    generationTone: s.object(
      "AI generation tone.",
      { toneType: s.string("Tone name."), toneSample: s.string("Tone sample text.") },
      { required: [] },
    ),
  },
  { required: [] },
);
const stepTiming: Record<string, JsonSchema> = {
  type: s.string("Apollo step type: auto_email, manual_email, call, action_item or a supported linkedin_step_* task."),
  waitMode: s.stringEnum("Wait interval unit.", ["minute", "hour", "day"]),
  waitTime: s.integer("Wait interval before this step."),
  autoSkipInXDays: s.integer("Days before skipping an unfinished task."),
};
const createSteps = s.array(
  "Steps in execution order. Use exactDatetime for every step in exact-time mode; otherwise supply waitTime and waitMode.",
  s.object(
    "New sequence step.",
    {
      ...stepTiming,
      exactDatetime: s.dateTime("Future scheduled time, later than preceding steps."),
      priority: s.stringEnum("Task priority.", ["high", "medium", "low"]),
      note: s.string("Step instructions."),
      maxEmailsPerDay: s.integer("Daily sending limit for this step.", { minimum: 0 }),
      emailerTouches: s.array("Email variants for this step.", createTouch),
    },
    { required: [] },
  ),
);
export const updateStepSchema: JsonSchema = s.object(
  "Sequence step. Retain IDs for existing steps and touches.",
  {
    id: s.string("Existing step ID. Omit to create a new step."),
    position: s.integer("One-based step position.", { minimum: 1 }),
    ...stepTiming,
    emailerTouches: s.array("Email variants to retain, update or add.", updateTouch),
  },
  { required: [] },
);
const sharingAccess = {
  userOrTeamId: s.string("Apollo user, team or subteam ID."),
  accessType: s.stringEnum("Granted access.", ["can_view", "can_edit", "full_access"]),
};
const sharedFields: Record<string, JsonSchema> = {
  name: s.string("Sequence name."),
  active: s.boolean("Activate scheduling when true; pause when false."),
  emailerScheduleId: s.string("Non-empty sending schedule ID from list_email_schedules."),
  labelNames: stringList("Sequence list names."),
  maxEmailsPerDay: s.integer("Maximum emails per day.", { minimum: 0 }),
  sameAccountReplyDelayDays: s.integer("Days to pause other contacts at the same account after a reply.", {
    minimum: 0,
    maximum: 1000,
  }),
};
const sequenceId = s.nonEmptyString("Apollo sequence ID.");
export const apolloSequenceActions: ActionDefinition[] = [
  defineProviderAction("apollo", {
    name: "create_sequence",
    description:
      "Create a sequence with steps and email variants. Inactive by default. Sending requires approved touches with non-empty bodies. To reassign ownership, call update_sequence after creation. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.object(
      "New sequence settings.",
      {
        ...sharedFields,
        folderId: s.string("Sequence folder ID."),
        sequenceByExactDaytime: s.boolean("Schedule all steps at exact times instead of relative waits."),
        markFinishedIfReply: s.boolean("Finish contacts when they reply."),
        markFinishedIfClick: s.boolean("Finish contacts when they click."),
        markFinishedIfInterested: s.boolean("Finish contacts marked interested."),
        markPausedIfOoo: s.boolean("Pause contacts on out-of-office replies."),
        daysToWaitBeforeMarkAsResponse: s.integer("Response attribution window in days."),
        createTaskIfEmailOpen: s.boolean("Create a task after repeated opens."),
        emailOpenTriggerTaskThreshold: s.integer("Open count that triggers task creation."),
        excludedAccountStageIds: idList("Excluded account stages."),
        excludedContactStageIds: idList("Excluded contact stages."),
        ignoreApolloGlobalEmailBounceList: s.boolean("Ignore Apollo's global bounce list when Apollo permits it."),
        sequenceRulesetId: s.string("Sequence ruleset ID."),
        emailerSteps: createSteps,
      },
      { required: [] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "update_sequence",
    description:
      "Update sequence settings, sharing or the complete step list. Omitted steps in emailerSteps are removed; retain every existing step and touch ID you want to keep. active=false pauses outreach. Credit usage: 0 credits.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.object(
      "Sequence changes.",
      {
        sequenceId,
        ...sharedFields,
        creationType: s.stringEnum("Sequence creation type.", ["draft", "new", "ai_assistant"]),
        userId: s.string("New owner user ID."),
        ccEmails: s.string("Comma-separated CC addresses."),
        bccEmails: s.string("Comma-separated BCC addresses."),
        sharingPermission: s.object(
          "Sequence sharing. Access changes require a suitable Apollo plan.",
          {
            visibility: s.stringEnum("Who can see the sequence.", ["restricted", "everyone"]),
            accessType: sharingAccess.accessType,
            addedSharingAccesses: s.array(
              "New shares.",
              s.object(
                "Share recipient.",
                {
                  ...sharingAccess,
                  userOrTeamType: s.stringEnum("Recipient kind.", ["user", "team", "subteam"]),
                },
                { required: [] },
              ),
            ),
            updatedSharingAccesses: s.array(
              "Shares to update.",
              s.object("Updated share.", sharingAccess, { required: [] }),
            ),
            deletedSharingAccesses: s.array(
              "Shares to remove.",
              s.object("Share to remove.", { userOrTeamId: sharingAccess.userOrTeamId }, { required: [] }),
            ),
          },
          { required: [] },
        ),
        emailerSteps: s.array("Complete ordered step list; omitted existing steps are removed.", updateStepSchema),
      },
      { required: ["sequenceId"] },
    ),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "activate_sequence",
    description: "Activate an Apollo sequence and resume scheduled outreach. Credit usage: 0 credits.",
    operationType: "write",
    requiredScopes: [],
    inputSchema: s.requiredObject("Sequence to activate.", { sequenceId }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "deactivate_sequence",
    description: "Deactivate an Apollo sequence and stop its scheduled outreach. Credit usage: 0 credits.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("Sequence to deactivate.", { sequenceId }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "archive_sequence",
    description: "Archive a sequence and end enrollment. Credit usage: 0 credits.",
    operationType: "destructive",
    requiredScopes: [],
    inputSchema: s.requiredObject("Sequence to archive.", { sequenceId }),
    outputSchema: rawOutput,
  }),
  defineProviderAction("apollo", {
    name: "list_email_schedules",
    description:
      "List sending schedules for sequence creation and updates. This endpoint is not paginated. Credit usage: 0 credits.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: emptyInput,
    outputSchema: listOutput("emailSchedules"),
  }),
];
