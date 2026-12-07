import type { ConnectorProxy, ConnectorProxyRequest } from "../../triggers/common/proxy.ts";
import type { JsonValue } from "../../triggers/common/types.ts";

import { Validator } from "@cfworker/json-schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { optionalInteger, optionalRecord } from "../../core/cast.ts";
import { resolveTriggerConfig } from "../../triggers/common/config.ts";
import { proxy } from "./executors.ts";
import { argocdApplicationEvent } from "./trigger-on-application-event.ts";

type Json = Record<string, JsonValue>;

const lastPoll = Date.parse("2026-12-06T11:00:00Z");
const thisPoll = "2026-12-06T12:00:00Z";
const everyEvent = ["sync_succeeded", "sync_failed", "health_degraded", "became_healthy"];
const started: JsonValue = { since: lastPoll, seen: {} };

interface ApplicationState {
  phase?: string;
  finishedAt?: string;
  dryRun?: boolean;
  health?: string;
  healthChangedAt?: string;
}

function application(name: string, state: ApplicationState): Json {
  return {
    metadata: { name, namespace: "argocd" },
    spec: { project: "team", source: { repoURL: "https://git.example.com/app" } },
    status: {
      sync: { status: "Synced" },
      health: { status: state.health ?? "Progressing", lastTransitionTime: state.healthChangedAt ?? null },
      operationState: {
        phase: state.phase ?? "Running",
        finishedAt: state.finishedAt ?? null,
        message: "done",
        operation: { sync: { dryRun: state.dryRun ?? false }, initiatedBy: { username: "bot" } },
        syncResult: { revision: "abc" },
      },
    },
  };
}

/** Serve a list of applications, and each by name; `details` overrides what reading one by name finds. */
function argocd(applications: Json[], details: Record<string, Json | number> = {}) {
  const requests: ConnectorProxyRequest[] = [];
  const connector: ConnectorProxy = {
    async execute(request) {
      requests.push(request);
      if (request.endpoint === "/api/v1/applications") return { status: 200, data: { items: applications } };
      const name = request.endpoint.split("/").at(-1)!;
      const found = details[name] ?? applications.find((item) => optionalRecord(item.metadata)?.name === name) ?? 404;
      return typeof found === "number" ? { status: found, data: {} } : { status: 200, data: found };
    },
  };
  return { connector, requests };
}

function poll(connector: ConnectorProxy, checkpoint: JsonValue, config: Json = { eventTypes: everyEvent }) {
  return argocdApplicationEvent.poll({
    config: resolveTriggerConfig(argocdApplicationEvent.snapshot.configInputs, config),
    checkpoint,
    now: new Date(thisPoll),
    connector,
  });
}

function failing(status: number, error = "boom"): ConnectorProxy {
  return { execute: async () => ({ status, data: { error } }) };
}

afterEach(() => vi.unstubAllGlobals());

describe("argocd.on_application_event", () => {
  it("records what already happened on the first poll without reporting it", async () => {
    const failed = application("web", { phase: "Failed", finishedAt: "2026-12-06T11:58:00Z" });
    const { connector } = argocd([failed]);

    const first = await poll(connector, null);
    const second = await poll(connector, first.checkpoint);

    expect(first.events).toEqual([]);
    expect(second.events).toEqual([]);
  });

  it("reports each kind of change once, oldest first, in the published shape", async () => {
    const { connector } = argocd([
      application("a", { health: "Healthy", healthChangedAt: "2026-12-06T11:40:00Z" }),
      application("b", { health: "Degraded", healthChangedAt: "2026-12-06T11:30:00Z" }),
      application("c", { phase: "Error", finishedAt: "2026-12-06T11:20:00Z" }),
      application("d", { phase: "Succeeded", finishedAt: "2026-12-06T11:10:00Z" }),
    ]);

    const first = await poll(connector, started);
    const second = await poll(connector, first.checkpoint);

    expect(first.events.map((event) => event.dedupeKey)).toEqual([
      "sync_succeeded:argocd/d:2026-12-06T11:10:00Z",
      "sync_failed:argocd/c:2026-12-06T11:20:00Z",
      "health_degraded:argocd/b:2026-12-06T11:30:00Z",
      "became_healthy:argocd/a:2026-12-06T11:40:00Z",
    ]);
    expect(first.events[2]!.payload).toMatchObject({
      event: "health_degraded",
      occurredAt: "2026-12-06T11:30:00Z",
      application: { name: "b", project: "team" },
      lastOperation: { revisions: ["abc"], initiatedBy: "bot" },
    });
    const output = argocdApplicationEvent.snapshot.outputs[0]!.jsonSchema as object;
    expect(new Validator(output, "2020-12").validate(first.events.map((event) => event.payload)).errors).toEqual([]);
    expect(second.events).toEqual([]);
  });

  it("asks for little more than names and statuses, and narrows by project and selector", async () => {
    const { connector, requests } = argocd([]);

    await poll(connector, started, { project: "team", selector: "tier=web" });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.query).toMatchObject({ projects: "team", selector: "tier=web" });
    expect(String(requests[0]!.query!.fields).split(",")).not.toContain("items.spec");
  });

  it("reports only failed syncs and degraded applications by default", async () => {
    const { connector, requests } = argocd([
      application("a", {
        phase: "Succeeded",
        finishedAt: "2026-12-06T11:10:00Z",
        health: "Healthy",
        healthChangedAt: "2026-12-06T11:10:05Z",
      }),
      application("b", { phase: "Failed", finishedAt: "2026-12-06T11:20:00Z" }),
    ]);

    const result = await poll(connector, started, {});

    expect(result.events.map((event) => event.payload.event)).toEqual(["sync_failed"]);
    expect(requests).toHaveLength(2);
  });

  it("does not mistake a dry run for a deployment", async () => {
    const { connector } = argocd([
      application("web", { phase: "Succeeded", finishedAt: "2026-12-06T11:30:00Z", dryRun: true }),
    ]);

    expect((await poll(connector, started)).events).toEqual([]);
  });

  it("still reports a health change after a dry run", async () => {
    const { connector } = argocd([
      application("web", {
        phase: "Succeeded",
        finishedAt: "2026-12-06T09:00:00Z",
        dryRun: true,
        health: "Degraded",
        healthChangedAt: "2026-12-06T11:30:00Z",
      }),
    ]);

    expect((await poll(connector, started)).events).toHaveLength(1);
  });

  it("waits for a failed sync that Argo CD is about to retry", async () => {
    const { connector } = argocd([application("web", { phase: "Running", finishedAt: "2026-12-06T11:30:00Z" })]);

    expect((await poll(connector, started)).events).toEqual([]);
  });

  it("ignores changes from before the last poll, as when the token gains access to an application", async () => {
    const { connector } = argocd([application("web", { phase: "Failed", finishedAt: "2026-12-06T09:00:00Z" })]);

    expect((await poll(connector, started)).events).toEqual([]);
  });

  it("reports a change that showed up after the poll that followed it", async () => {
    const late = application("web", { phase: "Failed", finishedAt: "2026-12-06T11:58:00Z" });
    const before = await poll(argocd([]).connector, started);

    const after = await poll(argocd([late]).connector, before.checkpoint);

    expect(after.events).toHaveLength(1);
  });

  it.each([
    ["on the first poll", null, 0],
    ["and reported", started, 1],
  ])("stays quiet about a change seen %s when its application drops out of a list and returns", async (...test) => {
    const [, checkpoint, reported] = test;
    const { connector } = argocd([application("web", { phase: "Failed", finishedAt: "2026-12-06T11:58:00Z" })]);

    const seen = await poll(connector, checkpoint);
    const missing = await poll(argocd([]).connector, seen.checkpoint);
    const returned = await poll(connector, missing.checkpoint);

    expect(seen.events).toHaveLength(reported);
    expect(returned.events).toEqual([]);
  });

  it.each([
    ["replaced by a newer one", application("web", { phase: "Running" })],
    ["on an application that was deleted", 404],
    ["on an application the token can no longer see", 403],
  ])("drops a change %s before it was read", async (_name, detail) => {
    const listed = application("web", { phase: "Failed", finishedAt: "2026-12-06T11:30:00Z" });

    expect((await poll(argocd([listed], { web: detail }).connector, started)).events).toEqual([]);
  });

  it("spreads a burst over several reads without losing or repeating a change", async () => {
    // Spanning more than the overlap makes the checkpoint move on between reads.
    const { connector } = argocd(
      Array.from({ length: 60 }, (_, index) =>
        application(`app-${index}`, {
          phase: "Failed",
          finishedAt: new Date(lastPoll + index * 50_000).toISOString(),
        }),
      ),
    );
    const reported: string[] = [];
    let checkpoint: JsonValue = started;
    let reads = 0;
    let hasMore = true;
    while (hasMore) {
      const page = await poll(connector, checkpoint);
      expect(page.checkpoint).not.toEqual(checkpoint);
      reported.push(...page.events.map((event) => String(optionalRecord(event.payload.application)?.name)));
      checkpoint = JSON.parse(JSON.stringify(page.checkpoint)) as JsonValue;
      hasMore = page.hasMore === true;
      reads += 1;
    }

    expect(reads).toBe(3);
    expect(reported).toEqual(Array.from({ length: 60 }, (_, index) => `app-${index}`));
    expect((await poll(connector, checkpoint)).events).toEqual([]);
  });

  it("accepts a server without applications", async () => {
    const connector: ConnectorProxy = { execute: async () => ({ status: 200, data: { items: null } }) };

    expect((await poll(connector, started)).events).toEqual([]);
  });

  it.each([
    ["an expired token", 401, "PollConnectionError"],
    ["a busy server", 429, "TransientPollError"],
    ["a server error", 502, "TransientPollError"],
    ["a list that is too large", 413, "PermanentPollError"],
  ])("classifies %s", async (_name, status, name) => {
    await expect(poll(failing(status), started)).rejects.toMatchObject({ name });
  });

  it("rejects a checkpoint it did not write", async () => {
    await expect(poll(argocd([]).connector, { since: "yesterday" })).rejects.toMatchObject({
      name: "PermanentPollError",
    });
  });

  it("reports a malformed selector, which Argo CD answers with a server error, as permanent", async () => {
    const message = "error parsing the selector: found '==', expected: identifier";
    vi.stubGlobal("fetch", async () => Response.json({ error: message, code: 2, message }, { status: 500 }));
    // The same conversion the Trigger runner applies to a failed proxy request.
    const connector: ConnectorProxy = {
      async execute(request, signal) {
        const result = await proxy(request, {
          signal,
          getCredential: async () => ({
            authType: "api_key",
            apiKey: "token",
            values: { baseUrl: "https://argocd.example.com" },
            profile: { accountId: "argocd:test", displayName: "test", grantedScopes: [] },
            metadata: {},
          }),
        });
        if (result.ok) return result.response;
        const details = optionalRecord(result.error.details);
        return {
          status: optionalInteger(details?.status) ?? 502,
          data: details?.details ?? { error: result.error.message },
        };
      },
    };

    await expect(poll(connector, started, { selector: "==" })).rejects.toMatchObject({
      name: "PermanentPollError",
      message: expect.stringContaining(message),
    });
  });
});
