import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "limrun";

/** Wording and spec fields that differ between the five instance types sharing one REST shape. */
interface LimrunInstanceKind {
  /** Action-name fragment, such as `ios` in `create_ios_instance`. */
  key: string;
  /** Noun used in descriptions, such as "iOS simulator". */
  noun: string;
  plural: string;
  /** Extra sentence for the create action, usually what the instance is for. */
  purpose: string;
  /** Spec fields only this instance type accepts at creation. */
  createSpec: Record<string, JsonSchema>;
  /** Spec fields that can still change on a running instance. */
  updateSpec: Record<string, JsonSchema>;
  /** Whether metadata accepts the grouping `name` that named-instance permissions match. */
  named?: boolean;
}

const labelsSchema = s.record(
  "Labels as string key-value pairs, used to group instances and to filter lists and usage reports.",
  s.string("Label value."),
);

const roleSchema = s.object(
  "Permissions delegated to code running inside the instance, such as reading an asset or a secret.",
  {
    permissions: s.array(
      "Permissions in resource:target:action form, for example asset:name/releases/app.zip:read. An empty list grants nothing.",
      s.nonEmptyString("One permission."),
      { maxItems: 100 },
    ),
  },
);

const envFromSecretSchema = s.record(
  "Environment variable names mapped to the secret that fills each one, given as a secret ID or name/<exact name>.",
  s.nonEmptyString("Secret ID or name/<exact name>."),
);

const fileFromSecretSchema = s.record(
  "File paths inside the sandbox mapped to the secret written to each one, given as a secret ID or name/<exact name>.",
  s.nonEmptyString("Secret ID or name/<exact name>."),
);

const tunnelSchema = s.nonEmptyString(
  "Name of a private tunnel the organization runs, so the instance can reach services in a private network. Creation fails while no connector holds the tunnel, and the instance becomes ready only after it attaches.",
);

const tunnelHeadersSchema = s.record(
  "HTTP headers the instance adds to every request it sends through the tunnel, so a shared backend can tell instances apart. They appear in network captures, so do not put secrets here.",
  s.string("Header value."),
);

const blockedDomainsSchema = s.array(
  "Domain names the device cannot resolve. Each entry is an exact name or a *. wildcard that covers subdomains but not the name itself.",
  s.nonEmptyString("Exact domain or *.domain wildcard."),
);

const locationClueSchema = (kinds: string[], extra: Record<string, JsonSchema> = {}): JsonSchema =>
  s.array(
    "Scheduling hints that place the instance near its user or pick a platform version.",
    s.object(
      "One scheduling hint.",
      {
        kind: s.stringEnum("Which hint this entry carries.", kinds),
        clientIp: s.nonEmptyString("IP address of the end user, for the ClientIP hint."),
        clientLocation: s.object(
          "Coordinates of the end user, for the ClientLocation hint. Takes precedence over ClientIP.",
          {
            latitude: s.number("Latitude in decimal degrees.", { minimum: -90, maximum: 90 }),
            longitude: s.number("Longitude in decimal degrees.", { minimum: -180, maximum: 180 }),
          },
        ),
        ...extra,
      },
      { required: ["kind"], additionalProperties: true },
    ),
  );

const snapshotConfigSchema = (extra: Record<string, JsonSchema> = {}): JsonSchema =>
  s.object(
    "Workspace snapshot to restore at start and save at termination, so later sandboxes skip repeated setup.",
    {
      key: s.nonEmptyString(
        "Organization-wide key to save under at termination. It is also restored unless restoreKeys says otherwise.",
      ),
      restoreKeys: s.array(
        "Keys to try restoring in order; each matches exactly first, then the newest key with that prefix.",
        s.nonEmptyString("Snapshot key or key prefix."),
      ),
      ttlSeconds: s.positiveInteger("Maximum age of the saved snapshot in seconds. Defaults to 30 days."),
      ...extra,
    },
    { optional: ["key", "restoreKeys", "ttlSeconds", ...Object.keys(extra)], additionalProperties: true },
  );

/** Spec fields every instance type accepts at creation. */
const sharedCreateSpec: Record<string, JsonSchema> = {
  inactivityTimeout: s.nonEmptyString(
    'Terminate after this long without activity, as a duration such as 3m, 10m or 1h. The timer starts once the instance is ready. "0" uses the organization default, which may be never.',
  ),
  hardTimeout: s.nonEmptyString(
    'Terminate this long after creation no matter what, as a duration such as 30m or 3h. Defaults to "0", meaning no hard limit.',
  ),
  jurisdiction: s.stringEnum(
    "Hard residency constraint: only regions in this jurisdiction are used, and creation fails when none has capacity.",
    ["us", "eu", "as"],
  ),
  region: s.nonEmptyString(
    "Preferred region, region group, or pipe-separated ordered list such as us-east1|us-west1. A preference only: creation overflows to other regions when these are full.",
  ),
  role: roleSchema,
};

const deviceKinds: LimrunInstanceKind[] = [
  {
    key: "ios",
    noun: "iOS simulator",
    plural: "iOS simulators",
    purpose: "Pre-install simulator builds through spec.initialAssets.",
    createSpec: {
      model: s.nonEmptyString(
        "Simulator model: iphone (default), iphone-se, iphone-17e, iphone-16-pro-max, iphone-duo, ipad, ipad-pro-13 or watch.",
      ),
      clues: locationClueSchema(["ClientIP", "ClientLocation", "OSVersion"], {
        osVersion: s.nonEmptyString('Major iOS version for the OSVersion hint, such as "26" or "27".'),
      }),
      initialAssets: s.array(
        "Apps and keychains to install before the simulator becomes ready.",
        s.object(
          "One asset to install.",
          {
            kind: s.stringEnum("What the asset is.", ["App", "Keychain"]),
            source: s.stringEnum("Which field locates the asset.", ["URL", "AssetName", "AssetID"]),
            url: s.url("Public URL of a zip or tar.gz archive of a simulator .app, when source is URL."),
            assetName: s.nonEmptyString("Name of an uploaded asset, when source is AssetName."),
            assetId: s.nonEmptyString("ID of an uploaded asset, when source is AssetID."),
            launchMode: s.stringEnum("Whether to bring a running app forward or relaunch it after install.", [
              "ForegroundIfRunning",
              "RelaunchIfRunning",
            ]),
          },
          { required: ["kind", "source"], additionalProperties: true },
        ),
      ),
      deviceState: s.object(
        "Simulator snapshot to restore at start and save back when the instance is deleted. It holds installed apps, their data, the keychain and privacy permissions.",
        {
          key: s.nonEmptyString(
            "Organization-wide snapshot key. A new key starts clean and the first save creates it.",
            {
              maxLength: 128,
            },
          ),
        },
        { additionalProperties: true },
      ),
      forceBundleId: s.nonEmptyString(
        "Bundle ID of an app to keep in the foreground once it is first seen there. It does not launch the app.",
      ),
      blockedDomains: blockedDomainsSchema,
      envFromSecret: envFromSecretSchema,
      tunnel: tunnelSchema,
      tunnelHeaders: tunnelHeadersSchema,
    },
    updateSpec: { envFromSecret: envFromSecretSchema },
  },
  {
    key: "android",
    noun: "Android emulator",
    plural: "Android emulators",
    purpose: "Pre-install APKs through spec.initialAssets.",
    createSpec: {
      model: s.stringEnum("Emulator form factor. Defaults to phone.", ["phone", "tablet"]),
      clues: locationClueSchema(["ClientIP", "ClientLocation", "OSVersion"], {
        osVersion: s.nonEmptyString('Android version for the OSVersion hint, such as "14" or "15".'),
      }),
      initialAssets: s.array(
        "Apps and configuration to apply before the emulator becomes ready.",
        s.object(
          "One asset to install, or one configuration to apply.",
          {
            kind: s.stringEnum("What the entry is.", ["App", "Configuration"]),
            source: s.stringEnum("Which field locates the app. Use a plural source to install split APKs together.", [
              "URL",
              "URLs",
              "AssetName",
              "AssetNames",
              "AssetIDs",
            ]),
            url: s.url("Public URL of an APK, when source is URL."),
            urls: s.array("Public URLs of split APKs, when source is URLs.", s.url("APK URL.")),
            assetName: s.nonEmptyString("Name of an uploaded asset, when source is AssetName."),
            assetNames: s.array(
              "Names of uploaded assets, when source is AssetNames.",
              s.nonEmptyString("Asset name."),
            ),
            assetIds: s.array("IDs of uploaded assets, when source is AssetIDs.", s.nonEmptyString("Asset ID.")),
            configuration: s.looseObject("Device configuration to apply, when kind is Configuration."),
          },
          { required: ["kind"], additionalProperties: true },
        ),
      ),
      sandbox: s.looseObject("Optional tooling to run beside the emulator.", {
        playwrightAndroid: s.looseObject(
          "Playwright for Android server reachable from status.sandbox.playwrightAndroid.url.",
          {
            enabled: s.boolean("Whether to start the Playwright server."),
            version: s.nonEmptyString("Playwright build to run, such as 1.60.0-lim.1."),
          },
        ),
      }),
      blockedDomains: blockedDomainsSchema,
      envFromSecret: envFromSecretSchema,
      tunnel: tunnelSchema,
      tunnelHeaders: tunnelHeadersSchema,
    },
    updateSpec: { envFromSecret: envFromSecretSchema },
  },
  {
    key: "macos",
    noun: "macOS virtual machine",
    plural: "macOS virtual machines",
    purpose: "macOS is enabled per organization, and creation fails with a message where it is not.",
    named: true,
    createSpec: {
      clues: locationClueSchema(["ClientIP", "ClientLocation"]),
      egressHeaders: s.object(
        "HTTP headers the virtual machine adds to its outgoing requests for the listed domains.",
        {
          domains: s.array("Domains the headers apply to.", s.nonEmptyString("Domain name.")),
          headers: s.record("Headers to add.", s.string("Header value.")),
        },
        { additionalProperties: true },
      ),
      tunnel: tunnelSchema,
      tunnelHeaders: tunnelHeadersSchema,
    },
    updateSpec: {},
  },
  {
    key: "xcode",
    noun: "Xcode build sandbox",
    plural: "Xcode build sandboxes",
    purpose:
      "The sandbox only provisions the remote Mac; syncing sources and running xcodebuild is done with the lim CLI or SDK.",
    createSpec: {
      clues: locationClueSchema(["ClientIP", "ClientLocation"]),
      snapshot: snapshotConfigSchema({
        paths: s.array("Paths to save. Omit to keep the whole workspace.", s.nonEmptyString("Workspace path.")),
      }),
      envFromSecret: envFromSecretSchema,
      fileFromSecret: fileFromSecretSchema,
    },
    updateSpec: { envFromSecret: envFromSecretSchema, fileFromSecret: fileFromSecretSchema },
  },
  {
    key: "gradle",
    noun: "Gradle build sandbox",
    plural: "Gradle build sandboxes",
    purpose:
      "The sandbox only provisions the remote builder; syncing sources and running Gradle is done with the lim CLI or SDK.",
    createSpec: {
      clues: locationClueSchema(["ClientIP", "ClientLocation"]),
      snapshot: snapshotConfigSchema(),
      envFromSecret: envFromSecretSchema,
      fileFromSecret: fileFromSecretSchema,
      tunnel: tunnelSchema,
    },
    updateSpec: { envFromSecret: envFromSecretSchema, fileFromSecret: fileFromSecretSchema },
  },
];

const includeCredentialsSchema = s.boolean(
  "Return the instance's own bearer credentials (status.token, status.streamToken and status.signedStreamUrl). They grant control of the instance to whoever holds them, so they are left out unless this is true.",
);

const instanceIdSchema = (noun: string): JsonSchema => s.nonEmptyString(`ID of the ${noun}.`);

const instanceSchema = (noun: string): JsonSchema =>
  s.looseRequiredObject(`The ${noun}.`, {
    metadata: s.looseObject("Identity and bookkeeping.", {
      id: s.string("Instance ID."),
      name: s.string("Grouping name that named-instance permissions match."),
      displayName: s.string("Human-readable name."),
      organizationId: s.string("Organization that owns and is billed for the instance."),
      labels: s.nullable(s.record("Labels on the instance.", s.string("Label value."))),
      createdAt: s.string("When the instance was created, as an RFC 3339 timestamp."),
      terminatedAt: s.string("When the instance terminated; present only once it has."),
    }),
    spec: s.looseObject("Requested configuration, with the timeouts and region the scheduler settled on.", {
      region: s.string("Region the instance runs in."),
      inactivityTimeout: s.string("Idle period after which the instance terminates."),
      hardTimeout: s.string("Lifetime after which the instance terminates regardless of activity."),
    }),
    status: s.looseObject("Observed state and the endpoints of the running instance.", {
      state: s.string("Lifecycle state: unknown, creating, assigned, ready, terminating or terminated."),
      errorMessage: s.string("Why the instance failed, when it did."),
      terminationReason: s.string("Why the instance ended: UserRequested, InactivityTimeout, HardTimeout or Unknown."),
      apiUrl: s.string("Base URL of the instance's own control endpoint, usable with the instance token."),
      mcpUrl: s.string("URL of the instance's own MCP server, usable with the instance token."),
    }),
  });

const etagSchema = s.nullableString(
  "Version of the running instance, to pass as ifMatch when updating it. Null once the instance has terminated.",
);

function instanceActions(kind: LimrunInstanceKind): ActionDefinition[] {
  const get = `${service}.get_${kind.key}_instance`;
  const list = `${service}.list_${kind.key}_instances`;
  const remove = `${service}.delete_${kind.key}_instance`;
  const metadataFields: Record<string, JsonSchema> = {
    displayName: s.nonEmptyString("Human-readable name shown in the console."),
    labels: labelsSchema,
  };
  if (kind.named) {
    metadataFields.name = s.nonEmptyString(
      "Grouping name, such as ci/checkout, that named-instance permissions match.",
    );
  }
  return [
    defineProviderAction(service, {
      name: `create_${kind.key}_instance`,
      operationType: "write",
      description: `Create a cloud ${kind.noun}. ${kind.purpose} The instance is billed to the organization until it terminates, so set an inactivity or hard timeout, or delete it when done.`,
      followUpActions: [get, remove],
      inputSchema: s.actionInput(
        {
          metadata: s.object("Name and labels for the new instance.", metadataFields, {
            optional: Object.keys(metadataFields),
          }),
          spec: s.looseObject("Configuration of the new instance. Every field is optional.", {
            ...sharedCreateSpec,
            ...kind.createSpec,
          }),
          wait: s.boolean(
            `Block until the ${kind.noun} is ready instead of returning it in the creating state. Without it, poll the get action until status.state is ready.`,
          ),
          reuseIfExists: s.boolean(
            "Return a running instance that already carries the same labels and region instead of creating another one.",
          ),
          includeCredentials: includeCredentialsSchema,
        },
        [],
        `Options for the new ${kind.noun}.`,
      ),
      outputSchema: s.actionOutput({ instance: instanceSchema(kind.noun) }, `The created ${kind.noun}.`),
    }),
    defineProviderAction(service, {
      name: `list_${kind.key}_instances`,
      operationType: "read",
      description: `List the organization's ${kind.plural}, including terminated ones unless a state filter excludes them.`,
      followUpActions: [get],
      inputSchema: s.actionInput(
        {
          state: s.nonEmptyString(
            "Only instances in this lifecycle state, such as ready or terminated. Separate several states with commas.",
          ),
          labelSelector: s.nonEmptyString("Only instances whose labels match, such as env=prod,team=mobile."),
          region: s.nonEmptyString("Only instances in this region."),
          limit: s.integer("Maximum number of instances to return. Defaults to 50.", { minimum: 1, maximum: 500 }),
          startingAfter: s.nonEmptyString("Instance ID to continue after: pass the last ID of the previous page."),
          endingBefore: s.nonEmptyString("Instance ID to page backwards from: pass the first ID of the current page."),
          includeCredentials: includeCredentialsSchema,
        },
        [],
        `Filters and paging for ${kind.plural}.`,
      ),
      outputSchema: s.actionOutput(
        { instances: s.array(`Matching ${kind.plural}.`, instanceSchema(kind.noun)) },
        `One page of ${kind.plural}.`,
      ),
    }),
    defineProviderAction(service, {
      name: `get_${kind.key}_instance`,
      operationType: "read",
      description: `Get one ${kind.noun} with its current state, endpoints and version tag. Use it to poll a new instance until it is ready.`,
      inputSchema: s.actionInput(
        { id: instanceIdSchema(kind.noun), includeCredentials: includeCredentialsSchema },
        ["id"],
        `Which ${kind.noun} to read.`,
      ),
      outputSchema: s.actionOutput(
        { instance: instanceSchema(kind.noun), etag: etagSchema },
        `The ${kind.noun} and its version tag.`,
      ),
    }),
    defineProviderAction(service, {
      name: `update_${kind.key}_instance`,
      operationType: "write",
      description: `Change the labels or delegated permissions of a running ${kind.noun}. Labels are replaced as a whole, so send every label that should remain.`,
      followUpActions: [get],
      inputSchema: s.actionInput(
        {
          id: instanceIdSchema(kind.noun),
          metadata: s.object("Metadata to replace.", { labels: labelsSchema }),
          spec: s.object(
            "Configuration that can change while the instance runs.",
            { role: roleSchema, ...kind.updateSpec },
            { optional: ["role", ...Object.keys(kind.updateSpec)] },
          ),
          ifMatch: s.nonEmptyString(
            "Version tag from the get action. The update is refused if the instance changed since. Omit it to apply the change to the current version.",
          ),
        },
        ["id"],
        `Changes to apply to the ${kind.noun}. Provide metadata, spec, or both.`,
      ),
      outputSchema: s.actionOutput(
        { id: s.string("ID of the updated instance."), updated: s.boolean("Always true when the update was applied.") },
        "Confirmation of the update.",
      ),
    }),
    defineProviderAction(service, {
      name: `delete_${kind.key}_instance`,
      operationType: "destructive",
      description: `Terminate a ${kind.noun} and stop its billing. Unsaved state on it is lost. Deleting an instance that already ended succeeds.`,
      followUpActions: [list],
      inputSchema: s.actionInput({ id: instanceIdSchema(kind.noun) }, ["id"], `Which ${kind.noun} to terminate.`),
      outputSchema: s.actionOutput(
        {
          id: s.string("ID of the terminated instance."),
          deleted: s.boolean("Always true when the request was accepted."),
        },
        "Confirmation of the termination.",
      ),
    }),
  ];
}

const sessionArtifactSchema = s.looseRequiredObject(
  "One recorded artifact.",
  {
    id: s.string("Artifact ID."),
    kind: s.string("Artifact kind: recording, appLog, eventLog, networkLog or performance."),
    downloadUrl: s.string("Short-lived signed URL to download the artifact."),
    bundleId: s.string("App the artifact belongs to, for app logs and performance captures."),
    startedAt: s.string("When capture started."),
    stoppedAt: s.string("When capture stopped."),
    expiresAt: s.string("When the artifact is deleted."),
    sizeBytes: s.integer("Artifact size in bytes."),
  },
  { optional: ["bundleId", "startedAt", "stoppedAt", "expiresAt", "sizeBytes"] },
);

const sessionArtifactActions = (key: string, noun: string, kinds: string[]): ActionDefinition =>
  defineProviderAction(service, {
    name: `list_${key}_session_artifacts`,
    operationType: "read",
    description: `List what an ${noun} session recorded: screen recordings, app logs, input event logs and similar captures, each with a download link. Artifacts remain available after the instance terminates.`,
    inputSchema: s.actionInput(
      {
        id: instanceIdSchema(noun),
        kind: s.stringEnum("Only artifacts of this kind.", kinds),
      },
      ["id"],
      "Which session to read artifacts from.",
    ),
    outputSchema: s.actionOutput(
      { artifacts: s.array("Recorded artifacts.", sessionArtifactSchema) },
      "Artifacts recorded for the instance.",
    ),
  });

const buildLogSchema = s.looseRequiredObject(
  "One persisted build record.",
  {
    id: s.string("Build ID."),
    status: s.string("Build outcome, such as succeeded or failed."),
    downloadUrl: s.string("Short-lived signed URL to download the full log."),
    exitCode: s.integer("Exit code of the build command."),
    startedAt: s.string("When the build started."),
    finishedAt: s.string("When the build finished."),
    buildDurationMs: s.integer("Build duration in milliseconds."),
    error: s.string("Failure summary, when the build failed."),
  },
  { optional: ["exitCode", "startedAt", "finishedAt", "buildDurationMs", "error"] },
);

const buildLogAction = (name: string, noun: string, description: string): ActionDefinition =>
  defineProviderAction(service, {
    name,
    operationType: "read",
    description,
    inputSchema: s.actionInput({ id: instanceIdSchema(noun) }, ["id"], "Which sandbox to read build records from."),
    outputSchema: s.actionOutput(
      { buildLogs: s.array("Build records, each with a log download link.", buildLogSchema) },
      "Builds recorded for the sandbox.",
    ),
  });

const gradleInstanceSnapshotSchema = s.looseObject(
  "Snapshot restore and save state of the sandbox, including the key it will save under.",
);

export const limrunInstanceActions: readonly ActionDefinition[] = [
  ...deviceKinds.flatMap(instanceActions),
  sessionArtifactActions("ios", "iOS simulator", ["recording", "appLog", "eventLog", "networkLog", "performance"]),
  sessionArtifactActions("android", "Android emulator", ["recording", "appLog", "eventLog", "networkLog"]),
  buildLogAction(
    "list_xcode_build_logs",
    "Xcode build sandbox",
    "List the xcodebuild runs an Xcode build sandbox recorded, with status, timing and a download link for each log. Records remain after the sandbox terminates.",
  ),
  buildLogAction(
    "list_xcode_bazel_build_logs",
    "Xcode build sandbox",
    "List the Bazel invocations an Xcode build sandbox recorded, with status, timing and download links for each log and its metadata.",
  ),
  buildLogAction(
    "list_gradle_build_logs",
    "Gradle build sandbox",
    "List the Gradle builds a Gradle build sandbox recorded, with status, timing and a download link for each log. Records remain after the sandbox terminates.",
  ),
  defineProviderAction(service, {
    name: "get_gradle_instance_snapshot",
    operationType: "read",
    description:
      "Read how a Gradle build sandbox's workspace snapshot is doing: which key was restored at start and whether the save at termination has been requested or published.",
    inputSchema: s.actionInput({ id: instanceIdSchema("Gradle build sandbox") }, ["id"], "Which sandbox to inspect."),
    outputSchema: s.actionOutput({ snapshot: gradleInstanceSnapshotSchema }, "Snapshot state of the sandbox."),
  }),
];
