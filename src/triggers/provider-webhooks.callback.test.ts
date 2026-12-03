import type { IntegrationReceiveContext } from "./common/integration.ts";

import { describe, expect, it } from "vitest";
import { boxItemEvent } from "../providers/box/trigger-on-item-event.ts";
import { convertkitSubscriberEvent } from "../providers/convertkit/trigger-on-subscriber-event.ts";
import { copperCrmEvent } from "../providers/copper/trigger-on-crm-event.ts";
import { eventbriteEvent } from "../providers/eventbrite/trigger-on-event.ts";
import { jotformSubmission } from "../providers/jotform/trigger-on-submission.ts";
import { keapEvent } from "../providers/keap/trigger-on-event.ts";
import { mailchimpAudienceEvent } from "../providers/mailchimp/trigger-on-audience-event.ts";
import { onfleetTaskEvent } from "../providers/onfleet/trigger-on-task-event.ts";
import { postmarkEmailEvent } from "../providers/postmark/trigger-on-email-event.ts";
import { basicAuthorizationHeader } from "../providers/provider-runtime.ts";
import { trelloModelEvent } from "../providers/trello/trigger-on-model-event.ts";
import { wufooFormEntry } from "../providers/wufoo/trigger-on-form-entry.ts";
import { unexpectedConnector, unexpectedStateWrites } from "./webhook-test-fixtures.ts";

describe("Provider callback triggers", () => {
  it("box.on_item_event receives matching webhook events and ignores mismatched webhook IDs", async () => {
    const base: IntegrationReceiveContext = {
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      payload: {},
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "sec",
      config: { targetType: "folder", targetId: "100", triggers: ["FILE.UPLOADED"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      state: { ...unexpectedStateWrites, checkpoint: null, subscription: { hookId: "wh-1" } },
      header: () => undefined,
      query: (name: string) => (name === "box_token" ? "sec" : undefined),
    };
    const matched = await boxItemEvent.receive({
      ...base,
      payload: { id: "evt-1", trigger: "FILE.UPLOADED", webhook: { id: "wh-1" }, source: { id: "f-9", type: "file" } },
    });
    expect(matched).toMatchObject({
      outcome: "event",
      dedupeKey: "evt-1",
      outputs: { event: "FILE.UPLOADED", targetId: "f-9" },
    });

    const ignored = await boxItemEvent.receive({
      ...base,
      payload: { id: "evt-2", trigger: "FILE.UPLOADED", webhook: { id: "wh-other" } },
    });
    expect(ignored).toMatchObject({ outcome: "ignored" });
  });

  it("trello.on_model_event handles HEAD verification and POST card events", async () => {
    const headRes = await trelloModelEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "tr-sec",
      config: { modelId: "board-1" },
      current: true,
      method: "HEAD",
      rawBody: new Uint8Array(),
      payload: {},
      header: () => undefined,
      query: (name: string) => (name === "trello_token" ? "tr-sec" : undefined),
    });
    expect(headRes).toMatchObject({ outcome: "respond", status: 200 });

    const postRes = await trelloModelEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "tr-sec",
      config: { modelId: "board-1", actionTypes: ["createCard"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { action: { id: "act-1", type: "createCard" }, model: { id: "board-1" } },
      header: () => undefined,
      query: (name: string) => (name === "trello_token" ? "tr-sec" : undefined),
    });
    expect(postRes).toMatchObject({ outcome: "event", dedupeKey: "act-1", outputs: { actionType: "createCard" } });
  });

  it("mailchimp.on_audience_event handles GET probe and POST subscribe events", async () => {
    const getRes = await mailchimpAudienceEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "mc-sec",
      config: { listId: "list-1", events: ["subscribe"] },
      current: true,
      method: "GET",
      rawBody: new Uint8Array(),
      payload: {},
      header: () => undefined,
      query: (name: string) => (name === "mc_token" ? "mc-sec" : undefined),
    });
    expect(getRes).toMatchObject({ outcome: "respond", status: 200 });

    const postRes = await mailchimpAudienceEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "mc-sec",
      config: { listId: "list-1", events: ["subscribe"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { type: "subscribe", fired_at: "2026-11-21 10:00:00", data: { id: "sub-1", list_id: "list-1" } },
      header: () => undefined,
      query: (name: string) => (name === "mc_token" ? "mc-sec" : undefined),
    });
    expect(postRes).toMatchObject({ outcome: "event", outputs: { event: "subscribe", listId: "list-1" } });
  });

  it("jotform.on_submission verifies callback token and emits submissionId", async () => {
    const res = await jotformSubmission.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "jf-sec",
      config: { formId: "form-9" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { submissionID: "sub-999", formID: "form-9", rawRequest: "{}" },
      header: () => undefined,
      query: (name: string) => (name === "jf_token" ? "jf-sec" : undefined),
    });
    expect(res).toMatchObject({
      outcome: "event",
      dedupeKey: "sub-999",
      outputs: { submissionId: "sub-999", formId: "form-9" },
    });
  });

  it("postmark.on_email_event verifies Basic auth and emits Delivery events", async () => {
    const auth = basicAuthorizationHeader("oomol:pm-sec");
    const res = await postmarkEmailEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "pm-sec",
      config: { messageStream: "outbound", events: ["Delivery"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { RecordType: "Delivery", MessageID: "msg-1", DeliveredAt: "2026-11-21T00:00:00Z" },
      header: (name: string) => (name.toLowerCase() === "authorization" ? auth : undefined),
      query: () => undefined,
    });
    expect(res).toMatchObject({ outcome: "event", outputs: { recordType: "Delivery", messageId: "msg-1" } });
  });

  it("onfleet.on_task_event echoes GET check challenge and handles POST taskCompleted", async () => {
    const checkRes = await onfleetTaskEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "of-sec",
      config: { trigger: "taskCompleted" },
      current: true,
      method: "GET",
      rawBody: new Uint8Array(),
      payload: {},
      header: () => undefined,
      query: (name: string) => (name === "of_token" ? "of-sec" : name === "check" ? "challenge-xyz" : undefined),
    });
    expect(checkRes).toEqual({ outcome: "respond", status: 200, body: "challenge-xyz", contentType: "text/plain" });

    const postRes = await onfleetTaskEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "of-sec",
      config: { trigger: "taskCompleted" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { triggerName: "taskCompleted", taskId: "task-9", time: 1700000000 },
      header: () => undefined,
      query: (name: string) => (name === "of_token" ? "of-sec" : undefined),
    });
    expect(postRes).toMatchObject({ outcome: "event", outputs: { triggerName: "taskCompleted", taskId: "task-9" } });
  });

  it("wufoo.on_form_entry validates HandshakeKey and emits EntryId", async () => {
    const res = await wufooFormEntry.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "wf-sec",
      config: { formHash: "z12345" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { HandshakeKey: "wf-sec", EntryId: "42" },
      header: () => undefined,
      query: () => undefined,
    });
    expect(res).toMatchObject({ outcome: "event", dedupeKey: "42", outputs: { entryId: "42", formHash: "z12345" } });
  });

  it("convertkit.on_subscriber_event verifies callback token and emits subscriber events", async () => {
    const res = await convertkitSubscriberEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "ck-sec",
      config: { eventName: "subscriber.subscriber_activate" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { subscriber: { id: 10, created_at: "2026-11-21T00:00:00Z" } },
      header: () => undefined,
      query: (name: string) => (name === "ck_token" ? "ck-sec" : undefined),
    });
    expect(res).toMatchObject({ outcome: "event", outputs: { event: "subscriber.subscriber_activate" } });
  });

  it("copper.on_crm_event verifies flattened body.token and matches resourceType/event", async () => {
    const res = await copperCrmEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "cp-sec",
      config: { resourceType: "opportunity", event: "new" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: {
        subscription_id: 1,
        type: "opportunity",
        event: "new",
        ids: [42],
        timestamp: 1700000000,
        token: "cp-sec",
      },
      header: () => undefined,
      query: () => undefined,
    });
    expect(res).toMatchObject({ outcome: "event", outputs: { resourceType: "opportunity", event: "new" } });
  });

  it("eventbrite.on_event verifies token and emits subscribed action", async () => {
    const res = await eventbriteEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "eb-sec",
      config: { organizationId: "org-1", actions: ["order.placed"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: {
        api_url: "https://www.eventbriteapi.com/v3/orders/1/",
        config: { action: "order.placed", webhook_id: "9" },
      },
      header: (name: string) => (name.toLowerCase() === "x-eventbrite-delivery" ? "eb-del-1" : undefined),
      query: (name: string) => (name === "eb_token" ? "eb-sec" : undefined),
    });
    expect(res).toMatchObject({ outcome: "event", dedupeKey: "eb-del-1", outputs: { action: "order.placed" } });
  });

  it("keap.on_event echoes X-Hook-Secret handshake and emits REST hook events", async () => {
    const handshake = await keapEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "kp-sec",
      config: { eventKey: "contact.add" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: {},
      header: (name: string) => (name.toLowerCase() === "x-hook-secret" ? "keap-verify-123" : undefined),
      query: (name: string) => (name === "keap_token" ? "kp-sec" : undefined),
    });
    expect(handshake).toMatchObject({
      outcome: "respond",
      status: 200,
      headers: { "x-hook-secret": "keap-verify-123" },
    });

    const evt = await keapEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "kp-sec",
      config: { eventKey: "contact.add" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { event_key: "contact.add", object_keys: [{ id: 88 }], timestamp: "2026-11-21T00:00:00Z" },
      header: () => undefined,
      query: (name: string) => (name === "keap_token" ? "kp-sec" : undefined),
    });
    expect(evt).toMatchObject({ outcome: "event", outputs: { eventKey: "contact.add" } });
  });
});
