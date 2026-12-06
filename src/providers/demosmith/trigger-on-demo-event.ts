import type { PollContext, PollDefinition, PollEvent, PollResult } from "../../triggers/common/poll.ts";
import type { ConnectorProxyResult } from "../../triggers/common/proxy.ts";
import type { JsonValue } from "../../triggers/common/types.ts";

import { isJsonObject } from "../../triggers/common/json.ts";
import {
  eventsPollOutputs,
  maximumPollEventsPerPage,
  PermanentPollError,
  PollConnectionError,
  TransientPollError,
} from "../../triggers/common/poll.ts";
import {
  demosmithDefaultDemoEvents,
  demosmithDemoEventStatuses,
  snapshot,
} from "./trigger-on-demo-event.definition.ts";

// GET /demos lists newest-created first, so one full page per status shows every demo that changed
// status since the last poll, except one that reaches a status at least a hundred demos created
// after it already have.
const demosmithPageSize = 100;
// Allowance for clock skew between this runtime and Demosmith's timestamps.
const changeTimeMarginMs = 5 * 60 * 1000;

/**
 * What one status list looked like at the last poll: the keys on its first
 * page, and when that poll ran. A demo that is not on the page yet but changed
 * before that poll was pushed back onto the page by a deletion or by another
 * demo leaving the status, so it is not a new status change.
 */
interface StatusCursor {
  readonly keys: readonly string[];
  readonly since: string;
}

interface ListedDemo {
  readonly key: string;
  readonly demoId: string;
  readonly inputRequestId: string | null;
  readonly changedAt: number;
  readonly demo: Readonly<Record<string, JsonValue>>;
}

export const demosmithDemoEvent: PollDefinition = {
  snapshot,
  buildOutputs: eventsPollOutputs,
  async poll(context): Promise<PollResult> {
    const eventTypes = configuredEventTypes(context.config);
    const previous = readCheckpoint(context.checkpoint);
    const checkpoint: Record<string, JsonValue> = {};
    const events: PollEvent[] = [];
    let hasMore = false;
    for (const eventType of eventTypes) {
      const demos = await listDemos(context, demosmithDemoEventStatuses[eventType]!);
      const cursor = previous?.[eventType];
      const deferred = new Set<string>();
      // Without a cursor this status is new to the subscription: record its current demos as the baseline.
      if (cursor) {
        const known = new Set(cursor.keys);
        const changedAfter = Date.parse(cursor.since) - changeTimeMarginMs;
        // Report the oldest changes first.
        for (const listed of [...demos].sort((left, right) => left.changedAt - right.changedAt)) {
          if (known.has(listed.key) || listed.changedAt < changedAfter) continue;
          if (events.length >= maximumPollEventsPerPage) {
            deferred.add(listed.key);
            continue;
          }
          events.push({
            dedupeKey: `${eventType}:${listed.key}`,
            payload: {
              event: eventType,
              demoId: listed.demoId,
              inputRequestId: listed.inputRequestId,
              demo: listed.demo,
            },
          });
        }
      }
      hasMore ||= deferred.size > 0;
      checkpoint[eventType] = {
        keys: demos.filter((listed) => !deferred.has(listed.key)).map((listed) => listed.key),
        // Deferred demos changed before this poll, so keep the earlier time until they are reported.
        since: deferred.size > 0 && cursor ? cursor.since : context.now.toISOString(),
      };
    }
    return { events, hasMore, checkpoint };
  },
};

function configuredEventTypes(config: Readonly<Record<string, JsonValue>>): string[] {
  const configured = Array.isArray(config.eventTypes)
    ? config.eventTypes.filter(
        (value): value is string => typeof value === "string" && Object.hasOwn(demosmithDemoEventStatuses, value),
      )
    : [];
  return configured.length > 0 ? configured : [...demosmithDefaultDemoEvents];
}

function readCheckpoint(value: JsonValue): Record<string, StatusCursor> | null {
  if (value === null) return null;
  if (!isJsonObject(value)) {
    throw new PermanentPollError("Demosmith checkpoint is invalid; recreate the Trigger to rebuild the baseline.");
  }
  const cursors: Record<string, StatusCursor> = {};
  for (const [eventType, cursor] of Object.entries(value)) {
    if (
      !isJsonObject(cursor) ||
      !Array.isArray(cursor.keys) ||
      !cursor.keys.every((key) => typeof key === "string") ||
      typeof cursor.since !== "string" ||
      Number.isNaN(Date.parse(cursor.since))
    ) {
      throw new PermanentPollError("Demosmith checkpoint is invalid; recreate the Trigger to rebuild the baseline.");
    }
    cursors[eventType] = { keys: cursor.keys.map(String), since: cursor.since };
  }
  return cursors;
}

async function listDemos(context: PollContext, status: string): Promise<ListedDemo[]> {
  let result: ConnectorProxyResult;
  try {
    result = await context.connector.execute(
      { endpoint: "/demos", method: "GET", query: { status, page_size: demosmithPageSize } },
      context.signal,
    );
  } catch (cause) {
    throw new TransientPollError("Demosmith demo list request failed.", { cause });
  }
  assertListSucceeded(result);
  if (!isJsonObject(result.data) || !Array.isArray(result.data.results)) {
    throw new TransientPollError("Demosmith returned an invalid demo list.");
  }
  const demos: ListedDemo[] = [];
  for (const demo of result.data.results) {
    if (!isJsonObject(demo) || typeof demo.id !== "string" || !demo.id || demo.status !== status) continue;
    // A finished demo changed status when it finished; a waiting demo when it last changed.
    const changedTime = status === "input_required" ? demo.updated_at : (demo.finished_at ?? demo.updated_at);
    const changedAt = typeof changedTime === "string" ? Date.parse(changedTime) : Number.NaN;
    if (Number.isNaN(changedAt)) continue;
    // A demo can stop for more than one answer, so each input request is its own event.
    const inputRequestId =
      status === "input_required" && isJsonObject(demo.input_request) && typeof demo.input_request.id === "string"
        ? demo.input_request.id
        : null;
    if (status === "input_required" && inputRequestId == null) continue;
    demos.push({
      key: inputRequestId == null ? demo.id : `${demo.id}:${inputRequestId}`,
      demoId: demo.id,
      inputRequestId,
      changedAt,
      demo,
    });
  }
  return demos;
}

function assertListSucceeded(result: ConnectorProxyResult): void {
  if (result.status >= 200 && result.status < 300) return;
  if (result.status === 401) throw new PollConnectionError("Demosmith rejected the API key.");
  if (result.status === 429 || result.status >= 500) {
    throw new TransientPollError(`Demosmith demo list failed with status ${result.status}.`);
  }
  const error = isJsonObject(result.data) && isJsonObject(result.data.error) ? result.data.error : undefined;
  const message = typeof error?.message === "string" ? error.message : `status ${result.status}`;
  throw new PermanentPollError(`Demosmith refused the demo list: ${message}`);
}
