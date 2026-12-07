import type { PollContext, PollDefinition, PollEvent, PollResult } from "../../triggers/common/poll.ts";
import type { ConnectorProxyRequest, ConnectorProxyResult } from "../../triggers/common/proxy.ts";
import type { JsonValue } from "../../triggers/common/types.ts";

import { sha256Hex } from "../../core/aws-sigv4.ts";
import { looseArray, optionalRecord, optionalString, recordOrEmpty, requiredRecord } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { isJsonObject } from "../../triggers/common/json.ts";
import {
  eventsPollOutputs,
  PermanentPollError,
  PollConnectionError,
  TransientPollError,
} from "../../triggers/common/poll.ts";
import { summarizeApplication, summarizeOperation } from "./runtime-responses.ts";
import { snapshot } from "./trigger-on-application-event.definition.ts";

/** Allowance for clock differences, and for a change that shows up a while after the time Argo CD recorded for it. */
const changeTimeMarginMs = 5 * 60 * 1000;
/** Each change costs one more request, so a burst is spread over several reads. */
const maximumChangesPerPoll = 25;
/** Keeps the checkpoint under the shared 64 KiB limit. */
const maximumSeenChanges = 2000;

/** The least that shows what changed. Every name is in the fixed set described at `applicationSummaryFields`. */
const changeFields = [
  "items.metadata.name",
  "items.metadata.namespace",
  "items.status.health",
  "items.status.operationState.phase",
  "items.status.operationState.finishedAt",
].join(",");

const operationEvents: Readonly<Record<string, string>> = {
  Succeeded: "sync_succeeded",
  Failed: "sync_failed",
  Error: "sync_failed",
};
const healthEvents: Readonly<Record<string, string>> = {
  Degraded: "health_degraded",
  Healthy: "became_healthy",
};

interface ApplicationChange {
  readonly event: string;
  readonly name: string;
  readonly namespace: string;
  readonly occurredAt: string;
  readonly time: number;
  /** Identifies this change across polls. */
  readonly id: string;
}

/**
 * Changes recorded before `since`, less the margin, are settled. Those after it
 * are new unless `seen` has their digest. It keeps each digest's time, and drops
 * it only once settled: an application can be missing from a list and come back.
 */
interface Checkpoint {
  readonly since: number;
  readonly seen: ReadonlyMap<string, number>;
}

export const argocdApplicationEvent: PollDefinition = {
  snapshot,
  buildOutputs: eventsPollOutputs,
  async poll(context): Promise<PollResult> {
    const checkpoint = readCheckpoint(context.checkpoint);
    const now = context.now.getTime();
    const since = checkpoint?.since ?? now;
    const recent = (await listChanges(context))
      .filter((change) => change.time >= since - changeTimeMarginMs)
      .sort((left, right) => left.time - right.time);
    // The first poll only records what has already happened.
    if (!checkpoint) return { events: [], hasMore: false, checkpoint: createCheckpoint(since, new Map(), recent) };

    const unseen = recent.filter((change) => !checkpoint.seen.has(digest(change)));
    const handled = unseen.slice(0, maximumChangesPerPoll);
    const deferred = unseen.slice(maximumChangesPerPoll);
    const events: PollEvent[] = [];
    for (const change of handled) {
      const event = await readEvent(context, change);
      if (event) events.push(event);
    }
    // Move on only as far as the oldest change still waiting to be reported.
    const nextSince = Math.max(since, deferred[0]?.time ?? now);
    return {
      events,
      hasMore: deferred.length > 0,
      checkpoint: createCheckpoint(nextSince, checkpoint.seen, handled),
    };
  },
};

function createCheckpoint(
  since: number,
  seen: ReadonlyMap<string, number>,
  handled: readonly ApplicationChange[],
): JsonValue {
  const added = handled.map((change): [string, number] => [digest(change), change.time]);
  const kept = [...seen, ...added].filter(([, time]) => time >= since - changeTimeMarginMs);
  if (kept.length > maximumSeenChanges) {
    throw new PermanentPollError("Too many applications changed at once. Limit the Trigger to one project.");
  }
  return { since, seen: Object.fromEntries(kept) };
}

function readCheckpoint(value: JsonValue): Checkpoint | undefined {
  if (value === null) return undefined;
  if (!isJsonObject(value) || typeof value.since !== "number" || !isJsonObject(value.seen)) {
    throw new PermanentPollError("Argo CD checkpoint is invalid; recreate the Trigger to start again from now.");
  }
  return { since: value.since, seen: new Map(Object.entries(value.seen).map(([key, time]) => [key, Number(time)])) };
}

function digest(change: ApplicationChange): string {
  return sha256Hex(change.id).slice(0, 12);
}

async function listChanges(context: PollContext): Promise<ApplicationChange[]> {
  const result = await send(context, {
    endpoint: "/api/v1/applications",
    method: "GET",
    query: {
      fields: changeFields,
      projects: optionalString(context.config.project) ?? null,
      selector: optionalString(context.config.selector) ?? null,
    },
  });
  assertSucceeded(result);
  const list = requiredRecord(result.data, "Argo CD application list", (message) => new TransientPollError(message));
  // An empty list has no items at all.
  return looseArray(list.items).flatMap((item) => readChanges(context, recordOrEmpty(item)));
}

/** The changes an application shows: how its latest sync ended, and the health it is in now. */
function readChanges(context: PollContext, application: Record<string, unknown>): ApplicationChange[] {
  const metadata = recordOrEmpty(application.metadata);
  const name = optionalString(metadata.name);
  const namespace = optionalString(metadata.namespace);
  if (!name || !namespace) return [];
  const status = recordOrEmpty(application.status);
  const operation = recordOrEmpty(status.operationState);
  const health = recordOrEmpty(status.health);
  const eventTypes = looseArray(context.config.eventTypes);
  // A failed sync waiting to retry has a finish time while its phase is still Running, which is no event.
  return [
    { event: operationEvents[optionalString(operation.phase) ?? ""], occurredAt: operation.finishedAt },
    { event: healthEvents[optionalString(health.status) ?? ""], occurredAt: health.lastTransitionTime },
  ].flatMap((candidate) => {
    const { event } = candidate;
    const occurredAt = optionalString(candidate.occurredAt);
    const time = Date.parse(occurredAt ?? "");
    if (!event || !occurredAt || Number.isNaN(time) || !eventTypes.includes(event)) return [];
    return { event, name, namespace, occurredAt, time, id: `${event}:${namespace}/${name}:${occurredAt}` };
  });
}

/** Read the application behind a change, or return undefined when there is nothing left to report about it. */
async function readEvent(context: PollContext, change: ApplicationChange): Promise<PollEvent | undefined> {
  const result = await send(context, {
    endpoint: `/api/v1/applications/${encodePathSegment(change.name)}`,
    method: "GET",
    query: { appNamespace: change.namespace },
  });
  // The application was deleted, or hidden from this token, since it was listed.
  if (result.status === 403 || result.status === 404) return undefined;
  assertSucceeded(result);
  const application = requiredRecord(result.data, "Argo CD application", (message) => new TransientPollError(message));
  // Something newer replaced the change since it was listed; the next poll reports that instead.
  if (!readChanges(context, application).some((current) => current.id === change.id)) return undefined;
  const lastOperation = summarizeOperation(optionalRecord(recordOrEmpty(application.status).operationState));
  if (lastOperation?.dryRun === true && Object.values(operationEvents).includes(change.event)) return undefined;
  const payload: unknown = {
    event: change.event,
    occurredAt: change.occurredAt,
    application: summarizeApplication(application),
    lastOperation,
  };
  if (!isJsonObject(payload)) throw new TransientPollError("Argo CD returned an invalid application.");
  return { dedupeKey: change.id, payload };
}

async function send(context: PollContext, request: ConnectorProxyRequest): Promise<ConnectorProxyResult> {
  try {
    return await context.connector.execute(request, context.signal);
  } catch (cause) {
    throw new TransientPollError("The Argo CD request failed.", { cause });
  }
}

function assertSucceeded(result: ConnectorProxyResult): void {
  if (result.status >= 200 && result.status < 300) return;
  const message = optionalString(recordOrEmpty(result.data).error) ?? `status ${result.status}`;
  if (result.status === 401 || result.status === 403) {
    throw new PollConnectionError(`Argo CD rejected the token: ${message}`);
  }
  if (result.status === 413) {
    throw new PermanentPollError("The Argo CD application list is too large. Limit the Trigger to one project.");
  }
  // Argo CD reports a malformed selector as a server error, which retrying cannot fix.
  const retryable =
    result.status === 429 || (result.status >= 500 && !message.startsWith("error parsing the selector"));
  if (retryable) throw new TransientPollError(`The Argo CD request failed: ${message}`);
  throw new PermanentPollError(`Argo CD refused the request: ${message}`);
}
