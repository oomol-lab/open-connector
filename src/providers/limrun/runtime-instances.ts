import type { ApiKeyProviderContext, ProviderActionHandlerSubset } from "../provider-executors.ts";
import type { LimrunActionHandler } from "./runtime.ts";

import {
  booleanString,
  compactObject,
  optionalBoolean,
  optionalInteger,
  optionalRecord,
  optionalString,
  requiredArray,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
} from "../provider-runtime.ts";
import { requestLimrun } from "./runtime.ts";

const service = "limrun";

/** REST collection of each instance type; the five share one resource shape. */
type LimrunInstanceCollection =
  | "ios_instances"
  | "android_instances"
  | "macos_instances"
  | "xcode_instances"
  | "gradle_instances";

/** A create that waits for readiness also waits for app installs and tunnel attachment. */
const createAndWaitTimeoutMs = 300_000;

/** How often an update without a pinned version re-reads the instance after losing a version race. */
const unpinnedUpdateAttempts = 3;

/** Bearer credentials for the instance itself, returned only when the caller asks for them. */
const instanceCredentialFields = new Set(["token", "streamToken", "signedStreamUrl"]);

export const limrunInstanceHandlers: ProviderActionHandlerSubset<typeof service, LimrunActionHandler> = {
  create_ios_instance: (input, context) => createInstance("ios_instances", input, context),
  list_ios_instances: (input, context) => listInstances("ios_instances", input, context),
  get_ios_instance: (input, context) => getInstance("ios_instances", input, context),
  update_ios_instance: (input, context) => updateInstance("ios_instances", input, context),
  delete_ios_instance: (input, context) => deleteInstance("ios_instances", input, context),
  list_ios_session_artifacts: (input, context) => listSessionArtifacts("ios_instances", input, context),

  create_android_instance: (input, context) => createInstance("android_instances", input, context),
  list_android_instances: (input, context) => listInstances("android_instances", input, context),
  get_android_instance: (input, context) => getInstance("android_instances", input, context),
  update_android_instance: (input, context) => updateInstance("android_instances", input, context),
  delete_android_instance: (input, context) => deleteInstance("android_instances", input, context),
  list_android_session_artifacts: (input, context) => listSessionArtifacts("android_instances", input, context),

  create_macos_instance: (input, context) => createInstance("macos_instances", input, context),
  list_macos_instances: (input, context) => listInstances("macos_instances", input, context),
  get_macos_instance: (input, context) => getInstance("macos_instances", input, context),
  update_macos_instance: (input, context) => updateInstance("macos_instances", input, context),
  delete_macos_instance: (input, context) => deleteInstance("macos_instances", input, context),

  create_xcode_instance: (input, context) => createInstance("xcode_instances", input, context),
  list_xcode_instances: (input, context) => listInstances("xcode_instances", input, context),
  get_xcode_instance: (input, context) => getInstance("xcode_instances", input, context),
  update_xcode_instance: (input, context) => updateInstance("xcode_instances", input, context),
  delete_xcode_instance: (input, context) => deleteInstance("xcode_instances", input, context),
  list_xcode_build_logs: (input, context) => listBuildLogs("xcode_instances", "build_logs", input, context),
  list_xcode_bazel_build_logs: (input, context) => listBuildLogs("xcode_instances", "bazel_build_logs", input, context),

  create_gradle_instance: (input, context) => createInstance("gradle_instances", input, context),
  list_gradle_instances: (input, context) => listInstances("gradle_instances", input, context),
  get_gradle_instance: (input, context) => getInstance("gradle_instances", input, context),
  update_gradle_instance: (input, context) => updateInstance("gradle_instances", input, context),
  delete_gradle_instance: (input, context) => deleteInstance("gradle_instances", input, context),
  list_gradle_build_logs: (input, context) => listBuildLogs("gradle_instances", "build_logs", input, context),
  async get_gradle_instance_snapshot(input, context) {
    const { payload } = await requestLimrun(context, {
      method: "GET",
      path: `${instancePath("gradle_instances", input)}/snapshot`,
    });
    return { snapshot: requiredResponseRecord(payload, "Limrun Gradle instance snapshot") };
  },
};

async function createInstance(
  collection: LimrunInstanceCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const wait = optionalBoolean(input.wait);
  const { payload } = await requestLimrun(context, {
    method: "POST",
    path: `/v1/${collection}`,
    query: { wait: booleanString(wait), reuseIfExists: booleanString(input.reuseIfExists) },
    body: compactObject({ metadata: optionalRecord(input.metadata), spec: optionalRecord(input.spec) }),
    timeoutMs: wait ? createAndWaitTimeoutMs : undefined,
  });
  return { instance: readInstance(payload, input) };
}

async function listInstances(
  collection: LimrunInstanceCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const limit = optionalInteger(input.limit);
  const { payload } = await requestLimrun(context, {
    method: "GET",
    path: `/v1/${collection}`,
    query: {
      state: optionalString(input.state),
      labelSelector: optionalString(input.labelSelector),
      region: optionalString(input.region),
      limit: limit === undefined ? undefined : String(limit),
      startingAfter: optionalString(input.startingAfter),
      endingBefore: optionalString(input.endingBefore),
    },
  });
  const instances = requiredArray(payload, "Limrun instance list", providerResponseError);
  return { instances: instances.map((instance) => readInstance(instance, input)) };
}

async function getInstance(
  collection: LimrunInstanceCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const { payload, etag } = await requestLimrun(context, { method: "GET", path: instancePath(collection, input) });
  return { instance: readInstance(payload, input), etag };
}

async function updateInstance(
  collection: LimrunInstanceCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const path = instancePath(collection, input);
  const body = compactObject({ metadata: optionalRecord(input.metadata), spec: optionalRecord(input.spec) });
  if (Object.keys(body).length === 0) throw providerInputError("metadata or spec is required");
  const pinned = optionalString(input.ifMatch);
  for (let attempt = 1; ; attempt += 1) {
    const ifMatch = pinned ?? (await readCurrentEtag(path, context));
    try {
      await requestLimrun(context, {
        method: "PATCH",
        path,
        body,
        // An entity tag is a quoted string; accept the bare version number an agent may have copied.
        headers: { "if-match": /^(?:W\/)?"/u.test(ifMatch) ? ifMatch : `"${ifMatch}"` },
      });
      return { id: requiredInputString(input.id, "id"), updated: true };
    } catch (error) {
      // Without a pinned version the caller asked for "whatever is current", and a starting
      // instance changes version on its own, so re-read instead of failing on that race.
      const lostRace = error instanceof ProviderRequestError && error.status === 412;
      if (pinned || !lostRace || attempt === unpinnedUpdateAttempts) throw error;
    }
  }
}

async function readCurrentEtag(path: string, context: ApiKeyProviderContext): Promise<string> {
  const { etag } = await requestLimrun(context, { method: "GET", path });
  // Only live instances carry a version; a terminated one can no longer be updated.
  if (!etag) throw providerInputError("The instance is no longer running, so it cannot be updated");
  return etag;
}

async function deleteInstance(
  collection: LimrunInstanceCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  await requestLimrun(context, { method: "DELETE", path: instancePath(collection, input) });
  return { id: requiredInputString(input.id, "id"), deleted: true };
}

async function listSessionArtifacts(
  collection: LimrunInstanceCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const { payload } = await requestLimrun(context, {
    method: "GET",
    path: `${instancePath(collection, input)}/session_artifacts`,
    query: { kind: optionalString(input.kind) },
  });
  return { artifacts: requiredArray(payload, "Limrun session artifact list", providerResponseError) };
}

async function listBuildLogs(
  collection: LimrunInstanceCollection,
  resource: "build_logs" | "bazel_build_logs",
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const { payload } = await requestLimrun(context, {
    method: "GET",
    path: `${instancePath(collection, input)}/${resource}`,
  });
  return { buildLogs: requiredArray(payload, "Limrun build log list", providerResponseError) };
}

function instancePath(collection: LimrunInstanceCollection, input: Record<string, unknown>): string {
  return `/v1/${collection}/${encodePathSegment(requiredInputString(input.id, "id"))}`;
}

function readInstance(value: unknown, input: Record<string, unknown>): Record<string, unknown> {
  const instance = requiredResponseRecord(value, "Limrun instance");
  const status = optionalRecord(instance.status);
  if (!status || optionalBoolean(input.includeCredentials)) return instance;
  return {
    ...instance,
    status: Object.fromEntries(Object.entries(status).filter(([field]) => !instanceCredentialFields.has(field))),
  };
}
