import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { bitbucketRepoEvent } from "../providers/bitbucket/trigger-on-repo-event.ts";
import { helpscoutConversationEvent } from "../providers/helpscout/trigger-on-conversation-event.ts";
import { paypalEvent } from "../providers/paypal/trigger-on-event.ts";
import { taigaProjectEvent } from "../providers/taiga/trigger-on-project-event.ts";
import { wiseEvent } from "../providers/wise/trigger-on-event.ts";
import { unexpectedConnector, unexpectedStateWrites } from "./webhook-test-fixtures.ts";

describe("Provider signature triggers", () => {
  it("bitbucket.on_repo_event verifies HMAC-SHA256 signature and emits subscribed events", async () => {
    const raw = new TextEncoder().encode(JSON.stringify({ push: { changes: [] } }));
    const sig = `sha256=${createHmac("sha256", "bb-secret").update(raw).digest("hex")}`;
    const headers: Record<string, string> = {
      "x-hub-signature": sig,
      "x-event-key": "repo:push",
      "x-request-uuid": "req-42",
      "x-hook-uuid": "{hook-1}",
    };
    const res = await bitbucketRepoEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "bb-secret",
      config: { workspace: "acme", repoSlug: "web", events: ["repo:push"] },
      current: true,
      method: "POST",
      rawBody: raw,
      payload: { push: { changes: [] } },
      header: (name: string) => headers[name.toLowerCase()],
      query: () => undefined,
    });
    expect(res).toMatchObject({
      outcome: "event",
      dedupeKey: "req-42",
      outputs: { event: "repo:push", hookUuid: "{hook-1}" },
    });

    const badSig = await bitbucketRepoEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "bb-secret",
      config: { workspace: "acme", repoSlug: "web", events: ["repo:push"] },
      current: true,
      method: "POST",
      rawBody: raw,
      payload: { push: { changes: [] } },
      header: () => "sha256=deadbeef",
      query: () => undefined,
    });
    expect(badSig).toMatchObject({ outcome: "respond", status: 401 });
  });

  it("paypal.on_event rejects events without the native verification headers", async () => {
    const res = await paypalEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "pp-sec",
      state: { ...unexpectedStateWrites, checkpoint: null, subscription: { hookId: "hook" } },
      config: { events: ["PAYMENT.CAPTURE.COMPLETED"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { id: "WH-1", event_type: "PAYMENT.CAPTURE.COMPLETED", resource_type: "capture" },
      header: () => undefined,
      query: (name: string) => (name === "pp_token" ? "pp-sec" : undefined),
    });
    expect(res).toMatchObject({ outcome: "respond", status: 401 });
  });

  it("helpscout.on_conversation_event verifies HMAC-SHA1 Base64 signature", async () => {
    const raw = new TextEncoder().encode(JSON.stringify({ id: 501, userUpdatedAt: "2026-11-21T00:00:00Z" }));
    const sig = createHmac("sha1", "hs-sec").update(raw).digest("base64");
    const headers: Record<string, string> = {
      "x-helpscout-signature": sig,
      "x-helpscout-event": "convo.created",
    };
    const res = await helpscoutConversationEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "hs-sec",
      config: { events: ["convo.created"] },
      current: true,
      method: "POST",
      rawBody: raw,
      payload: { id: 501, userUpdatedAt: "2026-11-21T00:00:00Z" },
      header: (name: string) => headers[name.toLowerCase()],
      query: () => undefined,
    });
    expect(res).toMatchObject({ outcome: "event", outputs: { event: "convo.created" } });
  });

  it("wise.on_event rejects unsigned events even with a valid callback token", async () => {
    const res = await wiseEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "wise-sec",
      config: { profileId: "123", triggerOn: "transfers#state-change" },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(),
      payload: { event_type: "transfers#state-change", subscription_id: "sub-1" },
      header: (name: string) => (name.toLowerCase() === "x-delivery-id" ? "del-1" : undefined),
      query: (name: string) => (name === "wise_token" ? "wise-sec" : undefined),
    });
    expect(res).toMatchObject({ outcome: "respond", status: 401 });
  });

  it("taiga.on_project_event verifies SHA-1 HMAC signature", async () => {
    const raw = new TextEncoder().encode(
      JSON.stringify({ type: "issue", action: "create", date: "2026-11-21", data: { id: 7 } }),
    );
    const sig = createHmac("sha1", "tg-sec").update(raw).digest("hex");
    const res = await taigaProjectEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "tg-sec",
      config: { projectId: 1, types: ["issue"], actions: ["create"] },
      current: true,
      method: "POST",
      rawBody: raw,
      payload: { type: "issue", action: "create", date: "2026-11-21", data: { id: 7 } },
      header: (name: string) => (name.toLowerCase() === "x-taiga-webhook-signature" ? sig : undefined),
      query: () => undefined,
    });
    expect(res).toMatchObject({ outcome: "event", outputs: { entityType: "issue", action: "create" } });
  });

  it("helpscout.on_conversation_event derives distinct deliveryIds for reply events with or without thread ID", async () => {
    const withThreadPayload = {
      id: 42,
      userUpdatedAt: "2026-11-21T00:00:00Z",
      _embedded: { threads: [{ id: 9001 }] },
    };
    const rawWithThread = Buffer.from(JSON.stringify(withThreadPayload));
    const sig1 = createHmac("sha1", "hs-sec").update(rawWithThread).digest("base64");
    const r1 = await helpscoutConversationEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "hs-sec",
      config: { events: ["convo.customer.reply.created"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(rawWithThread),
      payload: withThreadPayload,
      header: (k: string) =>
        ({ "x-helpscout-signature": sig1, "x-helpscout-event": "convo.customer.reply.created" })[k],
      query: () => undefined,
    });
    expect(r1).toMatchObject({ outcome: "event", dedupeKey: "convo.customer.reply.created:42:9001" });

    // Without _embedded.threads, two distinct replies sharing userUpdatedAt produce distinct deliveryIds
    const pA = { id: 42, userUpdatedAt: "2026-11-21T00:00:00Z", preview: "first reply" };
    const pB = { id: 42, userUpdatedAt: "2026-11-21T00:00:00Z", preview: "second reply" };
    const rawA = Buffer.from(JSON.stringify(pA));
    const rawB = Buffer.from(JSON.stringify(pB));
    const rA = await helpscoutConversationEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "hs-sec",
      config: { events: ["convo.customer.reply.created"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(rawA),
      payload: pA,
      header: (k: string) =>
        ({
          "x-helpscout-signature": createHmac("sha1", "hs-sec").update(rawA).digest("base64"),
          "x-helpscout-event": "convo.customer.reply.created",
        })[k],
      query: () => undefined,
    });
    const rB = await helpscoutConversationEvent.receive({
      bindingId: "binding-1",
      now: new Date("2026-11-21T00:00:00Z"),
      connector: unexpectedConnector,
      admit: true,
      callbackSecret: "hs-sec",
      config: { events: ["convo.customer.reply.created"] },
      current: true,
      method: "POST",
      rawBody: new Uint8Array(rawB),
      payload: pB,
      header: (k: string) =>
        ({
          "x-helpscout-signature": createHmac("sha1", "hs-sec").update(rawB).digest("base64"),
          "x-helpscout-event": "convo.customer.reply.created",
        })[k],
      query: () => undefined,
    });
    expect(rA.outcome).toBe("event");
    expect(rB.outcome).toBe("event");
    if (rA.outcome === "event" && rB.outcome === "event") {
      expect(rA.dedupeKey).not.toBe(rB.dedupeKey);
    }
  });
});
