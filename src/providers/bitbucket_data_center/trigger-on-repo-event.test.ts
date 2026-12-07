import type { ResolvedCredential } from "../../core/types.ts";
import type { IntegrationReceiveResult, IntegrationReconcileResult } from "../../triggers/common/integration.ts";
import type { ConnectorProxy } from "../../triggers/common/proxy.ts";
import type { JsonValue } from "../../triggers/common/types.ts";

import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optionalInteger, optionalRecord } from "../../core/cast.ts";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { TransientIntegrationError } from "../../triggers/common/integration.ts";
import { unexpectedConnector } from "../../triggers/webhook-test-fixtures.ts";
import { proxy } from "./executors.ts";
import { bitbucketDataCenterRepoEvent } from "./trigger-on-repo-event.ts";

const endpointUrl = "https://flow.example.com/callback?connector_subscription=nonce";
const config = { projectKey: "~jane", repositorySlug: "my-repo", events: ["pr:opened", "pr:reviewer:needs_work"] };
const webhooksUrl = "https://bitbucket.example.com/git/rest/api/latest/projects/~jane/repos/my-repo/webhooks";
const desiredWebhook = {
  name: "OOMOL Open Flow webhook",
  url: endpointUrl,
  active: true,
  events: config.events,
  configuration: { secret: "hook-secret" },
};
const credential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "token",
  values: { baseUrl: "https://bitbucket.example.com/git" },
  profile: { accountId: "test", displayName: "Test", grantedScopes: [] },
  metadata: {},
};

// Run webhook management through the provider's own proxy, as the trigger runtime does.
const connector: ConnectorProxy = {
  async execute(request, signal) {
    const result = await proxy(request, { getCredential: async () => credential, signal });
    return result.ok
      ? result.response
      : { status: optionalInteger(optionalRecord(result.error.details)?.status) ?? 502, data: null };
  },
};

let sent: Array<{ method: string; url: string; body: unknown }>;
let pages: Array<Record<string, unknown>>;

beforeEach(() => {
  sent = [];
  pages = [{ isLastPage: true, values: [] }];
  setDefaultGuardedFetchDnsLookup(null);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    sent.push({ method, url: String(input), body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    if (method === "GET") return Response.json(pages.shift());
    return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ ...desiredWebhook, id: 10 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

async function reconcile(
  active: boolean,
  saved: Array<Readonly<Record<string, JsonValue>>> = [],
  subscription: Readonly<Record<string, JsonValue>> = {},
): Promise<IntegrationReconcileResult> {
  return bitbucketDataCenterRepoEvent.reconcile({
    active,
    callbackSecret: "hook-secret",
    config,
    connector,
    endpointUrl,
    idempotencyKey: "key",
    now: new Date(0),
    state: {
      checkpoint: null,
      subscription,
      saveCheckpoint: async () => {},
      saveSubscription: async (value) => {
        saved.push(value);
      },
    },
  });
}

async function receive(
  eventKey: string,
  options: { secret?: string | null; payload?: Readonly<Record<string, JsonValue>>; requestId?: string } = {},
): Promise<IntegrationReceiveResult> {
  const payload = options.payload ?? { eventKey };
  const rawBody = new TextEncoder().encode(JSON.stringify(payload));
  const secret = options.secret === undefined ? "hook-secret" : options.secret;
  const signature =
    secret === null ? undefined : `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const headers: Record<string, string | undefined> = {
    "x-hub-signature": signature,
    "x-event-key": eventKey,
    "x-request-id": options.requestId,
  };
  return bitbucketDataCenterRepoEvent.receive({
    admit: true,
    bindingId: "binding",
    callbackSecret: "hook-secret",
    config,
    connector: unexpectedConnector,
    current: true,
    header: (name) => headers[name],
    method: "POST",
    now: new Date(0),
    payload,
    query: () => undefined,
    rawBody,
  });
}

describe("bitbucket_data_center.on_repo_event webhook", () => {
  it("creates a signed webhook under the instance's context path", async () => {
    const saved: Array<Readonly<Record<string, JsonValue>>> = [];
    expect(await reconcile(true, saved)).toEqual({ outcome: "ready" });

    expect(sent).toEqual([
      { method: "GET", url: `${webhooksUrl}?start=0`, body: undefined },
      { method: "POST", url: webhooksUrl, body: desiredWebhook },
    ]);
    expect(saved.at(-1)).toEqual({ hookId: "10", secret: "hook-secret" });
  });

  it("finds its webhook on a later page and restores changed settings", async () => {
    pages = [
      { isLastPage: false, nextPageStart: 40, values: [{ id: 3, url: "https://other.example.com" }] },
      { isLastPage: true, values: [{ id: 10, url: endpointUrl, active: false, events: ["pr:merged"] }] },
    ];
    expect(await reconcile(true)).toEqual({ outcome: "ready" });

    expect(sent).toEqual([
      { method: "GET", url: `${webhooksUrl}?start=0`, body: undefined },
      { method: "GET", url: `${webhooksUrl}?start=40`, body: undefined },
      { method: "PUT", url: `${webhooksUrl}/10`, body: desiredWebhook },
    ]);
  });

  it("still recognizes its webhook after someone edits the URL", async () => {
    const edited = { isLastPage: true, values: [{ id: 10, url: "https://edited.example.com" }] };
    pages = [edited, edited];
    const subscription = { hookId: "10", secret: "hook-secret" };

    expect(await reconcile(true, [], subscription)).toEqual({ outcome: "ready" });
    expect(await reconcile(false, [], subscription)).toEqual({ outcome: "ready" });

    expect(sent.filter(({ method }) => method !== "GET")).toEqual([
      { method: "PUT", url: `${webhooksUrl}/10`, body: desiredWebhook },
      { method: "DELETE", url: `${webhooksUrl}/10`, body: undefined },
    ]);
  });

  it.each([true, false])("changes nothing when the webhook list is incomplete (active=%s)", async (active) => {
    pages = [{ isLastPage: false, values: [] }];
    await expect(reconcile(active)).rejects.toThrow(TransientIntegrationError);
    expect(sent).toHaveLength(1);

    sent = [];
    pages = Array.from({ length: 50 }, (_, page) => ({ isLastPage: false, nextPageStart: page + 1, values: [] }));
    await expect(reconcile(active)).rejects.toThrow(TransientIntegrationError);
    expect(sent.every(({ method }) => method === "GET")).toBe(true);
  });

  it("removes only its own webhook when the trigger is turned off", async () => {
    pages = [
      {
        isLastPage: true,
        values: [
          { id: 3, url: "https://other.example.com" },
          { id: 10, url: endpointUrl },
        ],
      },
    ];
    expect(await reconcile(false)).toEqual({ outcome: "ready" });

    expect(sent.slice(1)).toEqual([{ method: "DELETE", url: `${webhooksUrl}/10`, body: undefined }]);
  });
});

describe("bitbucket_data_center.on_repo_event delivery", () => {
  it("emits a signed, subscribed event", async () => {
    expect(await receive("pr:opened", { requestId: "req-1" })).toEqual({
      outcome: "event",
      dedupeKey: "req-1",
      outputs: { event: "pr:opened", deliveryId: "req-1", body: { eventKey: "pr:opened" } },
    });
  });

  it("does not merge deliveries that lack a request ID", async () => {
    expect(await receive("pr:opened")).toMatchObject({ outcome: "event", dedupeKey: undefined });
  });

  it("reports both documented names for requested changes as the subscribed event", async () => {
    for (const eventKey of ["pr:reviewer:needs_work", "pr:reviewer:changes_requested"]) {
      expect(await receive(eventKey)).toMatchObject({ outcome: "event", outputs: { event: "pr:reviewer:needs_work" } });
    }
  });

  it("takes the event from the signed body, not the unsigned header", async () => {
    const payload = { eventKey: "pr:opened" };
    expect(await receive("pr:reviewer:needs_work", { payload })).toMatchObject({ outputs: { event: "pr:opened" } });
    expect(await receive("pr:opened", { payload: {} })).toMatchObject({ outcome: "respond", status: 400 });
  });

  it("rejects a delivery that is unsigned or signed with another secret", async () => {
    for (const secret of [null, "wrong"]) {
      expect(await receive("pr:opened", { secret })).toMatchObject({ outcome: "respond", status: 401 });
    }
  });

  // Bitbucket stops calling a webhook that keeps failing, so these must not read as failures.
  it("accepts unsigned connection tests and unsubscribed events without emitting them", async () => {
    expect(await receive("diagnostics:ping", { secret: null, payload: { test: true } })).toMatchObject({
      outcome: "ignored",
    });
    expect(await receive("pr:merged")).toMatchObject({ outcome: "ignored" });
  });
});
