import type { ApiKeyActionRequest } from "../provider-executors.ts";
import type { ApolloActionHandler } from "./runtime-common.ts";

import { optionalRecord } from "../../core/cast.ts";
import { apolloListResult, apolloPathId, requestApolloRecord } from "./runtime-common.ts";
function sharedSequenceBody(f: Record<string, unknown>): Record<string, unknown> {
  return {
    name: f.name,
    active: f.active,
    emailer_schedule_id: f.emailerScheduleId,
    label_names: f.labelNames,
    max_emails_per_day: f.maxEmailsPerDay,
    same_account_reply_delay_days: f.sameAccountReplyDelayDays,
  };
}
function mapSteps(value: unknown, creating: boolean) {
  return (value as Record<string, unknown>[] | undefined)?.map((step) => ({
    id: creating ? undefined : step.id,
    position: creating ? undefined : step.position,
    type: step.type,
    wait_mode: step.waitMode,
    wait_time: step.waitTime,
    auto_skip_in_x_days: step.autoSkipInXDays,
    exact_datetime: creating ? step.exactDatetime : undefined,
    priority: creating ? step.priority : undefined,
    note: creating ? step.note : undefined,
    max_emails_per_day: creating ? step.maxEmailsPerDay : undefined,
    emailer_touches: (step.emailerTouches as Record<string, unknown>[] | undefined)?.map((touch) => {
      const template = optionalRecord(touch.emailerTemplate);
      const tone = optionalRecord(touch.generationTone);
      return {
        id: creating ? undefined : touch.id,
        type: creating ? touch.type : undefined,
        include_signature: creating ? touch.includeSignature : undefined,
        status: touch.status,
        attachment_ids: touch.attachmentIds,
        emailer_template: template
          ? {
              id: creating ? template.id : undefined,
              subject: template.subject,
              body_html: template.bodyHtml,
            }
          : undefined,
        generation_options: creating
          ? undefined
          : (touch.generationOptions as Record<string, unknown>[] | undefined)?.map((o) => ({
              type: o.type,
              additional_prompt: o.additionalPrompt,
              signals: o.signals,
              field_name: o.fieldName,
            })),
        generation_tone: tone ? { tone_type: tone.toneType, tone_sample: tone.toneSample } : undefined,
      };
    }),
  }));
}
function sharingBody(value: unknown) {
  const f = optionalRecord(value);
  if (!f) return undefined;
  return {
    visibility: f.visibility,
    access_type: f.accessType,
    added_sharing_accesses: (f.addedSharingAccesses as Record<string, unknown>[] | undefined)?.map((a) => ({
      user_or_team_id: a.userOrTeamId,
      user_or_team_type: a.userOrTeamType,
      access_type: a.accessType,
    })),
    updated_sharing_accesses: (f.updatedSharingAccesses as Record<string, unknown>[] | undefined)?.map((a) => ({
      user_or_team_id: a.userOrTeamId,
      access_type: a.accessType,
    })),
    deleted_sharing_accesses: (f.deletedSharingAccesses as Record<string, unknown>[] | undefined)?.map((a) => ({
      user_or_team_id: a.userOrTeamId,
    })),
  };
}
export const apolloSequenceHandlers: Record<string, ApolloActionHandler> = {
  async create_sequence(input, fetcher) {
    const f = input.input;
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: "/api/v1/sequences",
        method: "POST",
        body: {
          ...sharedSequenceBody(f),
          folder_id: f.folderId,
          sequence_by_exact_daytime: f.sequenceByExactDaytime,
          mark_finished_if_reply: f.markFinishedIfReply,
          mark_finished_if_click: f.markFinishedIfClick,
          mark_finished_if_interested: f.markFinishedIfInterested,
          mark_paused_if_ooo: f.markPausedIfOoo,
          days_to_wait_before_mark_as_response: f.daysToWaitBeforeMarkAsResponse,
          create_task_if_email_open: f.createTaskIfEmailOpen,
          email_open_trigger_task_threshold: f.emailOpenTriggerTaskThreshold,
          excluded_account_stage_ids: f.excludedAccountStageIds,
          excluded_contact_stage_ids: f.excludedContactStageIds,
          ignore_apollo_global_email_bounce_list: f.ignoreApolloGlobalEmailBounceList,
          sequence_ruleset_id: f.sequenceRulesetId,
          emailer_steps: mapSteps(f.emailerSteps, true),
        },
      }),
    };
  },
  update_sequence: updateApolloSequence,
  async activate_sequence(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: `/api/v1/emailer_campaigns/${apolloPathId(input.input.sequenceId, "sequenceId")}/approve`,
        method: "POST",
      }),
    };
  },
  async deactivate_sequence(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: `/api/v1/emailer_campaigns/${apolloPathId(input.input.sequenceId, "sequenceId")}/abort`,
        method: "POST",
      }),
    };
  },
  async archive_sequence(input, fetcher) {
    return {
      raw: await requestApolloRecord(input, fetcher, {
        path: `/api/v1/emailer_campaigns/${apolloPathId(input.input.sequenceId, "sequenceId")}/archive`,
        method: "POST",
      }),
    };
  },
  async list_email_schedules(input, fetcher) {
    return apolloListResult(
      await requestApolloRecord(input, fetcher, { path: "/api/v1/emailer_schedules" }),
      "emailer_schedules",
      "emailSchedules",
    );
  },
};
export async function updateApolloSequence(
  input: ApiKeyActionRequest,
  fetcher: typeof fetch,
): Promise<{ raw: Record<string, unknown> }> {
  const f = input.input;
  return {
    raw: await requestApolloRecord(input, fetcher, {
      path: `/api/v1/sequences/${apolloPathId(f.sequenceId, "sequenceId")}`,
      method: "PUT",
      body: {
        ...sharedSequenceBody(f),
        creation_type: f.creationType,
        user_id: f.userId,
        cc_emails: f.ccEmails,
        bcc_emails: f.bccEmails,
        sharing_permission: sharingBody(f.sharingPermission),
        emailer_steps: mapSteps(f.emailerSteps, false),
      },
    }),
  };
}
