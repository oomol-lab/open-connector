import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { limrunInstanceActions } from "./instance-actions.ts";

const service = "limrun";

const organizationIdSchema = s.nonWhitespaceString(
  "Organization to act in. Defaults to the organization the API key belongs to.",
);

const assetIdSchema = s.nonEmptyString("ID of the asset, as returned by list_assets.");

const assetSchema = s.looseRequiredObject(
  "An app archive, keychain or machine image held in the organization's asset storage.",
  {
    id: s.string("Asset ID."),
    name: s.string("Lookup name, unique in the organization. Instances reference assets by this name."),
    kind: s.string("Asset kind: App, Keychain or MacOSSnapshot."),
    displayName: s.string("Human-readable name."),
    platform: s.string("Platform the asset targets: ios, android, xcode or macos."),
    md5: s.string("MD5 of the stored file; absent until bytes have been uploaded."),
    sizeBytes: s.integer("Stored file size in bytes."),
    expiresAt: s.string("When the asset is deleted, if it has a time to live."),
    signedDownloadUrl: s.string("Short-lived signed URL to download the file, when requested."),
    signedUploadUrl: s.string("Short-lived signed URL that accepts the file with an HTTP PUT, when requested."),
  },
  {
    optional: ["displayName", "platform", "md5", "sizeBytes", "expiresAt", "signedDownloadUrl", "signedUploadUrl"],
  },
);

/** Descriptive fields an asset accepts both when it is registered and when it is edited. */
const assetDetailFields: Record<string, JsonSchema> = {
  displayName: s.nonEmptyString("Human-readable name shown in the console."),
  bundleIdentifier: s.nonEmptyString("Bundle or package identifier of the app, such as com.example.app."),
  shortVersion: s.nonEmptyString("Marketing version of the app, such as 2.4.0."),
  buildVersion: s.nonEmptyString("Build number of the app."),
  deeplink: s.nonEmptyString("Deeplink to open after the app is installed."),
  ttl: s.nonEmptyString("How long to keep the asset, as a duration such as 24h. Omit to keep it until deleted."),
};

/** Fields that register an asset under a name. */
const assetRegistrationFields: Record<string, JsonSchema> = {
  kind: s.stringEnum("What the asset is. Defaults to App.", ["App", "Keychain"]),
  platform: s.stringEnum("Platform the asset targets.", ["ios", "android", "xcode", "macos"]),
  ...assetDetailFields,
};

const assetActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_assets",
    operationType: "read",
    description:
      "List the app archives, keychains and machine images in the organization's asset storage. Asset names are what instances take in spec.initialAssets.",
    followUpActions: [`${service}.get_asset`],
    inputSchema: s.actionInput(
      {
        nameFilter: s.nonEmptyString("Only the asset with exactly this name."),
        namePrefixFilter: s.nonEmptyString("Only assets whose name starts with this prefix."),
        kindFilter: s.stringEnum("Only assets of this kind.", ["App", "Keychain", "MacOSSnapshot"]),
        includeAppStore: s.boolean(
          "Also list the shared apps Limrun publishes, such as Expo Go builds under appstore/.",
        ),
        includeDownloadUrl: s.boolean("Add a short-lived signed download URL to every asset."),
        includeUploadUrl: s.boolean("Add a short-lived signed upload URL to every asset."),
        limit: s.positiveInteger("Maximum number of assets to return. Defaults to 50."),
      },
      [],
      "Filters for the asset list.",
    ),
    outputSchema: s.actionOutput({ assets: s.array("Matching assets.", assetSchema) }, "Assets in the organization."),
  }),
  defineProviderAction(service, {
    name: "get_asset",
    operationType: "read",
    description: "Get one asset by ID, optionally with signed URLs to download or replace its file.",
    inputSchema: s.actionInput(
      {
        assetId: assetIdSchema,
        includeDownloadUrl: s.boolean("Add a short-lived signed download URL."),
        includeUploadUrl: s.boolean("Add a short-lived signed upload URL."),
      },
      ["assetId"],
      "Which asset to read.",
    ),
    outputSchema: s.actionOutput({ asset: assetSchema }, "The asset."),
  }),
  defineProviderAction(service, {
    name: "get_or_create_asset",
    operationType: "write",
    description:
      "Register an asset name, or return the asset already registered under it, together with signed URLs. Send the file to signedUploadUrl with an HTTP PUT and Content-Type application/octet-stream; compare md5 first to skip an unchanged file. Use upload_asset instead when the file is in transit storage.",
    followUpActions: [`${service}.upload_asset`],
    inputSchema: s.actionInput(
      { name: s.nonEmptyString("Lookup name for the asset, such as releases/app.tar.gz."), ...assetRegistrationFields },
      ["name"],
      "The asset to register.",
    ),
    outputSchema: s.actionOutput({ asset: assetSchema }, "The asset with its signed upload and download URLs."),
  }),
  defineProviderAction(service, {
    name: "upload_asset",
    operationType: "write",
    description:
      "Upload a file from transit storage as an asset, registering the name when it is new and replacing the stored file when it exists. iOS apps must be a zip or tar.gz of a simulator .app folder; Android apps are APKs.",
    followUpActions: [`${service}.create_ios_instance`, `${service}.create_android_instance`],
    inputSchema: s.actionInput(
      {
        file: s.transitFile("The app archive, APK or keychain to upload."),
        name: s.nonEmptyString("Lookup name for the asset. Defaults to the file name."),
        ...assetRegistrationFields,
      },
      ["file"],
      "The file to upload and how to register it.",
    ),
    outputSchema: s.actionOutput(
      {
        asset: s.looseRequiredObject(
          "The asset the file was stored under.",
          {
            id: s.string("Asset ID."),
            name: s.string("Lookup name to pass to instances."),
            kind: s.string("Asset kind."),
            platform: s.string("Platform the asset targets."),
            expiresAt: s.string("When the asset is deleted, if it has a time to live."),
          },
          { optional: ["platform", "expiresAt"] },
        ),
        sizeBytes: s.integer("Number of bytes uploaded."),
        uploaded: s.boolean("Always true when the storage accepted the file."),
      },
      "Confirmation of the upload.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_asset_upload_urls",
    operationType: "read",
    description:
      "Get fresh signed URLs for replacing an asset's file and its icon, plus the MD5 of the file currently stored.",
    inputSchema: s.actionInput({ assetId: assetIdSchema }, ["assetId"], "Which asset to get upload URLs for."),
    outputSchema: s.actionOutput(
      {
        uploadUrls: s.looseRequiredObject(
          "Signed URLs for the asset.",
          {
            signedUploadUrl: s.string("URL that accepts the file with an HTTP PUT."),
            signedIconUploadUrl: s.string("URL that accepts a PNG icon with an HTTP PUT and Content-Type image/png."),
            md5: s.string("MD5 of the stored file; absent when nothing has been uploaded."),
            iconUrl: s.string("Signed URL of the current icon, when the key may read the asset."),
          },
          { optional: ["md5", "iconUrl"] },
        ),
      },
      "Upload URLs for the asset.",
    ),
  }),
  defineProviderAction(service, {
    name: "update_asset",
    operationType: "write",
    description: "Edit an asset's descriptive details or time to live. The lookup name cannot be changed.",
    followUpActions: [`${service}.get_asset`],
    inputSchema: s.actionInput(
      {
        assetId: assetIdSchema,
        ...assetDetailFields,
        targetSdk: s.nonEmptyString("SDK version the app targets."),
      },
      ["assetId"],
      "Which asset to edit and the fields to change. Provide at least one field.",
    ),
    outputSchema: s.actionOutput(
      { assetId: s.string("ID of the edited asset."), updated: s.boolean("Always true when the edit was applied.") },
      "Confirmation of the edit.",
    ),
  }),
  defineProviderAction(service, {
    name: "delete_asset",
    operationType: "destructive",
    description: "Delete an asset and its stored file. Instances can no longer install it by name.",
    inputSchema: s.actionInput({ assetId: assetIdSchema }, ["assetId"], "Which asset to delete."),
    outputSchema: s.actionOutput(
      { assetId: s.string("ID of the deleted asset."), deleted: s.boolean("Always true when the asset was deleted.") },
      "Confirmation of the deletion.",
    ),
  }),
];

const timeBoundsSchema = (subject: string): JsonSchema =>
  s.object(
    `Bounds on when instances ${subject}, as RFC 3339 timestamps. Both bounds are inclusive.`,
    {
      gte: s.dateTime("Earliest time to include."),
      lte: s.dateTime("Latest time to include."),
    },
    { optional: ["gte", "lte"] },
  );

/** Filters both usage reports accept; at least one time bound is required. */
const analyticsFilterFields: Record<string, JsonSchema> = {
  from: s.dateTime("Include instances started at or after this RFC 3339 time."),
  to: s.dateTime("Include instances started before this RFC 3339 time."),
  startedAt: timeBoundsSchema("started"),
  stoppedAt: timeBoundsSchema("terminated"),
  labels: s.nonEmptyString("Only instances whose labels match, such as env=prod,team=mobile."),
  region: s.nonEmptyString("Only instances in this region."),
  timezone: s.nonEmptyString("IANA timezone used to group time buckets. Defaults to America/Los_Angeles."),
};

const analyticsActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_usage_analytics",
    operationType: "read",
    description:
      "Report the organization's usage over a period: instance counts, runtime and billed minutes, credits and cost, per platform and region, as a time series with totals. At least one time bound is required.",
    followUpActions: [`${service}.list_instance_usage`],
    inputSchema: s.actionInput(
      {
        ...analyticsFilterFields,
        bucket: s.stringEnum("Width of each time bucket in the series.", ["minute", "hour", "day", "week"]),
      },
      [],
      "Period and filters for the usage report.",
    ),
    outputSchema: s.actionOutput(
      {
        analytics: s.looseRequiredObject(
          "Usage for the period.",
          {
            asOf: s.string("When the figures were computed."),
            series: s.array(
              "One entry per time bucket, with usage keyed by platform and then by region.",
              s.looseObject("Usage in one time bucket.", { timestamp: s.string("Start of the bucket.") }),
            ),
            summary: s.looseObject("Totals for the whole period, keyed by platform and then by region."),
          },
          { optional: ["summary"] },
        ),
      },
      "The usage report.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_instance_usage",
    operationType: "read",
    description:
      "Report usage instance by instance over a period: the runtime, billed minutes, credits, cost, platform, region and labels of every billed instance. At least one time bound is required.",
    inputSchema: s.actionInput(analyticsFilterFields, [], "Period and filters for the per-instance report."),
    outputSchema: s.actionOutput(
      {
        analytics: s.looseRequiredObject("Per-instance usage for the period.", {
          asOf: s.string("When the figures were computed."),
          series: s.array(
            "One entry per minute in which instances were billed.",
            s.looseObject("Instances billed in one minute bucket.", {
              timestamp: s.string("Start of the bucket."),
              instances: s.array("Usage of each instance.", s.looseObject("Usage of one instance.")),
            }),
          ),
        }),
      },
      "The per-instance usage report.",
    ),
  }),
];

const accessTokenActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "create_access_token",
    operationType: "write",
    description:
      "Mint a short-lived access token limited to the given permissions, for handing narrow access to another client, such as control of one instance. The token is returned once and cannot be read again.",
    followUpActions: [`${service}.revoke_access_token`],
    inputSchema: s.actionInput(
      {
        permissions: s.array(
          "Permissions to grant, in resource:target:action form, such as ios:<instance-id>:control or asset:name/releases/app.zip:read. Each must be covered by the API key's own permissions.",
          s.nonEmptyString("One permission."),
          { minItems: 1 },
        ),
        ttlSeconds: s.positiveInteger(
          "Lifetime of the token in seconds. The longest an API key can grant is four hours.",
        ),
      },
      ["permissions"],
      "The token to mint.",
    ),
    outputSchema: s.actionOutput(
      {
        accessToken: s.looseRequiredObject("The minted token.", {
          id: s.string("Token ID, used to revoke it."),
          token: s.string("The bearer token. Treat it as a secret."),
          permissions: s.array("Permissions the token holds.", s.string("One permission.")),
          expiresAt: s.string("When the token stops working."),
        }),
      },
      "The minted access token.",
    ),
  }),
  defineProviderAction(service, {
    name: "revoke_access_token",
    operationType: "destructive",
    description: "Revoke an access token before it expires, by the ID returned when it was minted.",
    inputSchema: s.actionInput(
      { id: s.nonEmptyString("ID of the token to revoke.") },
      ["id"],
      "Which token to revoke.",
    ),
    outputSchema: s.actionOutput(
      { id: s.string("ID of the revoked token."), revoked: s.boolean("Always true when the token was revoked.") },
      "Confirmation of the revocation.",
    ),
  }),
];

/** Wording for the three snapshot stores, which share list, get and delete. */
interface LimrunSnapshotKind {
  key: string;
  noun: string;
  holds: string;
}

const snapshotKinds: LimrunSnapshotKind[] = [
  {
    key: "ios",
    noun: "iOS simulator snapshot",
    holds: "installed apps, their data, the keychain and privacy permissions of a simulator",
  },
  { key: "xcode", noun: "Xcode workspace snapshot", holds: "the saved workspace of an Xcode build sandbox" },
  { key: "gradle", noun: "Gradle workspace snapshot", holds: "the saved workspace of a Gradle build sandbox" },
];

const snapshotSchema = (noun: string): JsonSchema =>
  s.looseRequiredObject(
    `One ${noun}.`,
    {
      key: s.string("Organization-wide key the snapshot is saved under."),
      publishedAt: s.string("When the snapshot was last saved."),
      archiveSizeBytes: s.integer("Size of the stored archive in bytes."),
      expiresAt: s.string("When the snapshot is deleted."),
    },
    { optional: ["publishedAt", "archiveSizeBytes", "expiresAt"] },
  );

function snapshotActions(kind: LimrunSnapshotKind): ActionDefinition[] {
  return [
    defineProviderAction(service, {
      name: `list_${kind.key}_snapshots`,
      operationType: "read",
      description: `List the organization's ${kind.noun}s. Each holds ${kind.holds} and is restored by passing its key when creating an instance.`,
      inputSchema: s.actionInput(
        {
          prefix: s.nonEmptyString("Only snapshots whose key starts with this prefix."),
          limit: s.integer("Maximum number of snapshots to return. Defaults to 25.", { minimum: 1, maximum: 100 }),
          offset: s.nonNegativeInteger("Number of snapshots to skip: pass nextOffset from the previous page."),
          organizationId: organizationIdSchema,
        },
        [],
        "Filters and paging for the snapshot list.",
      ),
      outputSchema: s.looseRequiredObject(
        "One page of snapshots.",
        {
          snapshots: s.array("Matching snapshots.", snapshotSchema(kind.noun)),
          nextOffset: s.integer("Offset of the next page; absent on the last page."),
        },
        { optional: ["nextOffset"] },
      ),
    }),
    defineProviderAction(service, {
      name: `get_${kind.key}_snapshot`,
      operationType: "read",
      description: `Get one ${kind.noun} by key, with its size and when it was saved.`,
      inputSchema: s.actionInput(
        { key: s.nonEmptyString("Snapshot key."), organizationId: organizationIdSchema },
        ["key"],
        "Which snapshot to read.",
      ),
      outputSchema: s.actionOutput({ snapshot: snapshotSchema(kind.noun) }, "The snapshot."),
    }),
    defineProviderAction(service, {
      name: `delete_${kind.key}_snapshot`,
      operationType: "destructive",
      description: `Delete one ${kind.noun}. Instances created with its key afterwards start clean.`,
      inputSchema: s.actionInput(
        { key: s.nonEmptyString("Snapshot key."), organizationId: organizationIdSchema },
        ["key"],
        "Which snapshot to delete.",
      ),
      outputSchema: s.actionOutput(
        {
          key: s.string("Key of the deleted snapshot."),
          deleted: s.boolean("Always true when the snapshot was deleted."),
        },
        "Confirmation of the deletion.",
      ),
    }),
  ];
}

const secretIdSchema = s.nonEmptyString("ID of the secret, starting with secret_.");

const secretSchema = s.looseRequiredObject("A secret container. Its value is never returned.", {
  id: s.string("Secret ID."),
  name: s.string("Name, unique in the organization. Instances reference it as name/<name>."),
  type: s.string("Caller-defined type label."),
  organizationId: s.string("Organization that owns the secret."),
  metadata: s.looseObject("Caller-defined descriptive metadata."),
  state: s.string("Lifecycle state: pending, ready or deleting."),
  storageLocation: s.string("Jurisdiction the value is stored in."),
  createdAt: s.string("When the secret was created."),
});

const secretActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "create_secret",
    operationType: "write",
    description:
      "Create an empty secret container. Write its value afterwards with set_secret_value, then reference it from an instance's envFromSecret or fileFromSecret. A name already in use is refused.",
    followUpActions: [`${service}.set_secret_value`],
    inputSchema: s.actionInput(
      {
        name: s.nonEmptyString("Name for the secret, unique in the organization."),
        type: s.nonEmptyString("Type label describing what the secret holds, such as generic."),
        metadata: s.looseObject("Descriptive metadata to store beside the secret. Not secret itself."),
      },
      ["name", "type"],
      "The secret to create.",
    ),
    outputSchema: s.actionOutput({ secret: secretSchema }, "The created secret."),
  }),
  defineProviderAction(service, {
    name: "list_secrets",
    operationType: "read",
    description: "List the organization's secrets with their names, types and metadata. Values are never included.",
    inputSchema: s.actionInput(
      {
        nameFilter: s.nonEmptyString("Only the secret with exactly this name."),
        limit: s.positiveInteger("Maximum number of secrets to return."),
        offset: s.nonNegativeInteger("Number of secrets to skip."),
        organizationId: organizationIdSchema,
      },
      [],
      "Filters and paging for the secret list.",
    ),
    outputSchema: s.looseRequiredObject("One page of secrets.", {
      secrets: s.array("Matching secrets.", secretSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "get_secret",
    operationType: "read",
    description: "Get one secret's name, type, metadata and state by ID. The value is never returned.",
    inputSchema: s.actionInput(
      { secretId: secretIdSchema, organizationId: organizationIdSchema },
      ["secretId"],
      "Which secret to read.",
    ),
    outputSchema: s.actionOutput({ secret: secretSchema }, "The secret."),
  }),
  defineProviderAction(service, {
    name: "update_secret",
    operationType: "write",
    description: "Replace a secret's descriptive metadata. The value is not touched.",
    inputSchema: s.actionInput(
      { secretId: secretIdSchema, metadata: s.looseObject("Metadata to store, replacing what is there.") },
      ["secretId", "metadata"],
      "Which secret to edit and its new metadata.",
    ),
    outputSchema: s.actionOutput({ secret: secretSchema }, "The edited secret."),
  }),
  defineProviderAction(service, {
    name: "set_secret_value",
    operationType: "write",
    description:
      "Write a new value to a secret, replacing the current one for instances created afterwards. The value goes straight to secret storage and cannot be read back through this provider.",
    inputSchema: s.actionInput(
      {
        secretId: secretIdSchema,
        secretValue: s.string("The secret value, up to 64 KiB of UTF-8 text.", { minLength: 1 }),
      },
      ["secretId", "secretValue"],
      "Which secret to write and its new value.",
    ),
    outputSchema: s.actionOutput(
      { secretId: s.string("ID of the secret."), written: s.boolean("Always true when the value was stored.") },
      "Confirmation of the write.",
    ),
  }),
  defineProviderAction(service, {
    name: "delete_secret",
    operationType: "destructive",
    description:
      "Delete a secret and every version of its value. Instances that reference it can no longer start with it.",
    inputSchema: s.actionInput(
      { secretId: secretIdSchema, organizationId: organizationIdSchema },
      ["secretId"],
      "Which secret to delete.",
    ),
    outputSchema: s.actionOutput(
      {
        secretId: s.string("ID of the deleted secret."),
        deleted: s.boolean("Always true when the secret was deleted."),
      },
      "Confirmation of the deletion.",
    ),
  }),
];

export const limrunActions: readonly ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_identity",
    operationType: "read",
    description:
      "Show which organization the API key belongs to, the permissions it holds and when it expires. Use it to confirm the account before creating billable instances.",
    inputSchema: s.actionInput({}, [], "No input is required."),
    outputSchema: s.actionOutput(
      {
        identity: s.looseRequiredObject(
          "The caller's identity.",
          {
            type: s.string("Kind of principal the key represents, such as organization."),
            credentialId: s.string("ID of the API key in use."),
            organization: s.looseObject("Organization the key belongs to.", {
              id: s.string("Organization ID."),
              displayName: s.string("Organization name."),
            }),
            permissions: s.array("Permissions the key holds.", s.string("One permission.")),
            expiresAt: s.string("When the key expires."),
          },
          { optional: ["credentialId", "organization", "permissions", "expiresAt"] },
        ),
      },
      "The identity behind the API key.",
    ),
  }),
  ...limrunInstanceActions,
  ...assetActions,
  ...analyticsActions,
  ...accessTokenActions,
  ...snapshotKinds.flatMap(snapshotActions),
  ...secretActions,
];
