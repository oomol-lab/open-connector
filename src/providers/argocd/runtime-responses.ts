import { isDeepStrictEqual } from "node:util";
import {
  looseArray,
  optionalInteger,
  optionalIntegerOrNull,
  optionalRawString,
  optionalRecord,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  recordOrEmpty,
} from "../../core/cast.ts";
import { providerResponseError } from "../provider-runtime.ts";

const failedHookPhases = ["Failed", "Error"];

/**
 * The parts of an Application that {@link summarizeApplication} reads, for the
 * list request's `fields` parameter. Argo CD's API reference leaves `fields`
 * out, but its own web UI depends on it: complete Applications run to tens of
 * kilobytes each, and lists are not paginated.
 *
 * The server knows a fixed set of names and silently drops any other, so a new
 * field here must be in `appFields` in its `forwarder_overwrite.go` for every
 * supported release. `spec` is requested whole because its parts were only added
 * in v3.5. A server that ignores `fields` sends complete Applications, which
 * summarize the same.
 */
export const applicationSummaryFields: string = [
  "metadata.name",
  "metadata.namespace",
  "metadata.labels",
  "spec",
  "operation.sync",
  "status.sync.status",
  "status.health",
  "status.summary",
]
  .map((field) => `items.${field}`)
  .join(",");

/** Summarize an Application for lists and for the result of starting an operation. */
export function summarizeApplication(application: Record<string, unknown>): Record<string, unknown> {
  const metadata = recordOrEmpty(application.metadata);
  const spec = recordOrEmpty(application.spec);
  const status = recordOrEmpty(application.status);
  const health = recordOrEmpty(status.health);
  const destination = recordOrEmpty(spec.destination);
  return {
    name: optionalRawString(metadata.name) ?? "",
    namespace: optionalStringOrNull(metadata.namespace),
    project: optionalStringOrNull(spec.project),
    labels: readLabels(metadata.labels),
    sources: readSources(spec),
    destination: {
      server: optionalStringOrNull(destination.server),
      name: optionalStringOrNull(destination.name),
      namespace: optionalStringOrNull(destination.namespace),
    },
    autoSync: isAutoSyncEnabled(spec),
    syncStatus: optionalStringOrNull(recordOrEmpty(status.sync).status),
    ...summarizeHealth(health),
    healthChangedAt: optionalStringOrNull(health.lastTransitionTime),
    // Argo CD keeps the requested operation here until it finishes, and clears the previous result when it accepts one.
    operationInProgress: optionalRecord(application.operation) !== undefined,
    images: optionalStringArray(recordOrEmpty(status.summary).images) ?? [],
  };
}

/** Describe an Application in full, for get_application and refresh_application. */
export function describeApplication(application: Record<string, unknown>): Record<string, unknown> {
  const status = recordOrEmpty(application.status);
  return {
    ...summarizeApplication(application),
    comparedRevisions: readRevisions(recordOrEmpty(status.sync)),
    // Argo CD appends to the history, so the last entry is the newest.
    deployedRevisions: readRevisions(recordOrEmpty(looseArray(status.history).at(-1))),
    conditions: looseArray(status.conditions)
      .map(recordOrEmpty)
      .map((condition) => ({
        type: optionalRawString(condition.type) ?? "",
        message: optionalStringOrNull(condition.message),
        lastTransitionTime: optionalStringOrNull(condition.lastTransitionTime),
      })),
    lastOperation: summarizeOperation(optionalRecord(status.operationState)),
    history: looseArray(status.history)
      .map(recordOrEmpty)
      .map((entry) => ({
        id: optionalInteger(entry.id) ?? 0,
        revisions: readRevisions(entry),
        deployedAt: optionalStringOrNull(entry.deployedAt),
        initiatedBy: optionalStringOrNull(recordOrEmpty(entry.initiatedBy).username),
      }))
      .reverse(),
    resources: looseArray(status.resources)
      .map(recordOrEmpty)
      .map((resource) => ({
        ...summarizeResourceRef(resource),
        version: optionalRawString(resource.version) ?? "",
        syncStatus: optionalStringOrNull(resource.status),
        ...summarizeHealth(recordOrEmpty(resource.health)),
        requiresPruning: resource.requiresPruning === true,
      })),
  };
}

/** Whether the Application combines several sources, which decides how a sync names revisions. */
export function hasMultipleSources(application: Record<string, unknown>): boolean {
  return looseArray(recordOrEmpty(application.spec).sources).length > 0;
}

export function summarizeTreeNode(node: Record<string, unknown>): Record<string, unknown> {
  return {
    ...summarizeResourceRef(node),
    version: optionalRawString(node.version) ?? "",
    uid: optionalStringOrNull(node.uid),
    ...summarizeHealth(recordOrEmpty(node.health)),
    info: Object.fromEntries(
      looseArray(node.info)
        .map(recordOrEmpty)
        .map((item) => [optionalRawString(item.name) ?? "", optionalRawString(item.value) ?? ""]),
    ),
    images: optionalStringArray(node.images) ?? [],
    createdAt: optionalStringOrNull(node.createdAt),
    parents: looseArray(node.parentRefs).map(recordOrEmpty).map(summarizeResourceRef),
  };
}

export function summarizeEvent(event: Record<string, unknown>): Record<string, unknown> {
  const involvedObject = recordOrEmpty(event.involvedObject);
  return {
    type: optionalStringOrNull(event.type),
    reason: optionalStringOrNull(event.reason),
    message: optionalStringOrNull(event.message),
    count: optionalIntegerOrNull(event.count),
    firstTimestamp: optionalStringOrNull(event.firstTimestamp),
    lastTimestamp: optionalStringOrNull(event.lastTimestamp),
    source: optionalString(recordOrEmpty(event.source).component) ?? optionalStringOrNull(event.reportingComponent),
    involvedObject: {
      kind: optionalStringOrNull(involvedObject.kind),
      namespace: optionalStringOrNull(involvedObject.namespace),
      name: optionalStringOrNull(involvedObject.name),
    },
  };
}

export function summarizeSyncWindows(value: unknown): Record<string, unknown>[] {
  return looseArray(value)
    .map(recordOrEmpty)
    .map((window) => ({
      kind: optionalStringOrNull(window.kind),
      schedule: optionalStringOrNull(window.schedule),
      duration: optionalStringOrNull(window.duration),
      manualSync: window.manualSync === true,
    }));
}

/**
 * Describe how one managed resource differs from its source, or return
 * undefined when it does not. Argo CD reports each state as serialized JSON,
 * with `null` for a resource absent from that side.
 */
export function summarizeResourceDiff(item: Record<string, unknown>): Record<string, unknown> | undefined {
  const live = parseResourceState(item.normalizedLiveState) ?? parseResourceState(item.liveState);
  const target = parseResourceState(item.targetState);
  if (!live && !target) return undefined;
  if (!live) return { ...summarizeResourceRef(item), change: "missing", differences: [] };
  if (!target) return { ...summarizeResourceRef(item), change: "extra", differences: [] };
  if (item.modified !== true) return undefined;
  // The predicted state is the live one after a sync, so defaults the cluster fills in do not show up as differences.
  const desired = parseResourceState(item.predictedLiveState) ?? target;
  return { ...summarizeResourceRef(item), change: "modified", differences: compareValues(live, desired, "") };
}

interface ValueDifference {
  path: string;
  live: unknown;
  desired: unknown;
}

/** List the differing fields. Arrays of different lengths are reported whole, since their items cannot be paired up. */
function compareValues(live: unknown, desired: unknown, path: string): ValueDifference[] {
  if (isDeepStrictEqual(live, desired)) return [];
  const liveRecord = optionalRecord(live);
  const desiredRecord = optionalRecord(desired);
  if (liveRecord && desiredRecord) {
    const keys = new Set([...Object.keys(liveRecord), ...Object.keys(desiredRecord)]);
    return [...keys].flatMap((key) =>
      compareValues(readOwn(liveRecord, key), readOwn(desiredRecord, key), `${path}/${escapeJsonPointer(key)}`),
    );
  }
  if (Array.isArray(live) && Array.isArray(desired) && live.length === desired.length) {
    return live.flatMap((item, index) => compareValues(item, desired[index], `${path}/${index}`));
  }
  return [{ path, live: live ?? null, desired: desired ?? null }];
}

/** Keys come from user data such as ConfigMaps, so one named `constructor` must not read an inherited property. */
function readOwn(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function escapeJsonPointer(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

function parseResourceState(value: unknown): Record<string, unknown> | undefined {
  const text = optionalString(value);
  if (!text) return undefined;
  try {
    return optionalRecord(JSON.parse(text));
  } catch {
    throw providerResponseError("Argo CD returned a resource state that is not valid JSON");
  }
}

/** Summarize the state of the current or most recent sync or rollback. */
export function summarizeOperation(state: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!state) return null;
  const operation = recordOrEmpty(state.operation);
  const result = recordOrEmpty(state.syncResult);
  return {
    phase: optionalStringOrNull(state.phase),
    message: optionalStringOrNull(state.message),
    dryRun: recordOrEmpty(operation.sync).dryRun === true,
    startedAt: optionalStringOrNull(state.startedAt),
    finishedAt: optionalStringOrNull(state.finishedAt),
    initiatedBy: optionalStringOrNull(recordOrEmpty(operation.initiatedBy).username),
    revisions: readRevisions(result),
    failedResources: looseArray(result.resources)
      .map(recordOrEmpty)
      .filter(
        (resource) =>
          resource.status === "SyncFailed" || failedHookPhases.includes(optionalString(resource.hookPhase) ?? ""),
      )
      .map((resource) => ({ ...summarizeResourceRef(resource), message: optionalStringOrNull(resource.message) })),
  };
}

function summarizeResourceRef(resource: Record<string, unknown>): Record<string, unknown> {
  return {
    group: optionalRawString(resource.group) ?? "",
    kind: optionalRawString(resource.kind) ?? "",
    namespace: optionalStringOrNull(resource.namespace),
    name: optionalRawString(resource.name) ?? "",
  };
}

function summarizeHealth(health: Record<string, unknown>): Record<string, unknown> {
  return { healthStatus: optionalStringOrNull(health.status), healthMessage: optionalStringOrNull(health.message) };
}

/** `enabled: false` turns automated sync off while keeping its settings. */
function isAutoSyncEnabled(spec: Record<string, unknown>): boolean {
  const automated = optionalRecord(recordOrEmpty(spec.syncPolicy).automated);
  return automated !== undefined && automated.enabled !== false;
}

/** An Application has either `sources` or a single `source`; the unused one may still be present but blank. */
function readSources(spec: Record<string, unknown>): Record<string, unknown>[] {
  const sources = looseArray(spec.sources);
  return (sources.length > 0 ? sources : [spec.source])
    .map(recordOrEmpty)
    .filter((source) => optionalString(source.repoURL) !== undefined)
    .map((source) => ({
      repoURL: optionalRawString(source.repoURL) ?? "",
      path: optionalStringOrNull(source.path),
      chart: optionalStringOrNull(source.chart),
      targetRevision: optionalStringOrNull(source.targetRevision),
    }));
}

/** Several sources report `revisions`; a single one reports `revision`. */
function readRevisions(value: Record<string, unknown>): string[] {
  const revisions = optionalStringArray(value.revisions);
  if (revisions && revisions.length > 0) return revisions;
  const revision = optionalString(value.revision);
  return revision ? [revision] : [];
}

/** Keep labels with empty values, which are meaningful in Kubernetes. */
function readLabels(value: unknown): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(recordOrEmpty(value))) {
    const text = optionalRawString(entry);
    if (text !== undefined) labels[key] = text;
  }
  return labels;
}
