import type { ApiKeyProviderContext, ProviderActionHandlerSubset } from "../provider-executors.ts";
import type { LimrunActionHandler } from "./runtime.ts";

import {
  compactObject,
  optionalInteger,
  optionalRawString,
  optionalRecord,
  optionalString,
  optionalStringArray,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  providerInputError,
  providerResponseError,
  readProviderErrorTextBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { readLimrunIdentity, requestLimrun, resolveLimrunOrganizationId } from "./runtime.ts";

const service = "limrun";

/** Access tokens are minted and revoked by a dedicated token service, not the control plane. */
const tokenServiceBaseUrl = "https://sts.limrun.com";

/** Secret values live in the storage backend; the control plane only hands out a short-lived grant. */
const secretStorageBaseUrl = "https://secretmanager.googleapis.com";
const secretStorageResource = /^projects\/[a-zA-Z0-9-]+\/secrets\/secret_[0-9a-z]{26}$/u;
const maxSecretValueBytes = 64 * 1024;

type LimrunSnapshotCollection = "ios_snapshots" | "xcode_snapshots" | "gradle_snapshots";

export const limrunOrganizationHandlers: ProviderActionHandlerSubset<typeof service, LimrunActionHandler> = {
  async get_identity(_input, context) {
    return { identity: await readLimrunIdentity(context) };
  },

  async get_usage_analytics(input, context) {
    const { payload } = await requestLimrun(context, {
      method: "GET",
      path: "/v1/analytics",
      query: { ...analyticsQuery(input), bucket: optionalString(input.bucket) },
    });
    return { analytics: requiredResponseRecord(payload, "Limrun analytics") };
  },
  async list_instance_usage(input, context) {
    const { payload } = await requestLimrun(context, {
      method: "GET",
      path: "/v1/analytics/instances",
      query: analyticsQuery(input),
    });
    return { analytics: requiredResponseRecord(payload, "Limrun instance analytics") };
  },

  async create_access_token(input, context) {
    const { payload } = await requestLimrun(context, {
      method: "POST",
      baseUrl: tokenServiceBaseUrl,
      path: "/v1/access_tokens",
      body: compactObject({
        permissions: optionalStringArray(input.permissions),
        ttlSeconds: optionalInteger(input.ttlSeconds),
      }),
    });
    return { accessToken: requiredResponseRecord(payload, "Limrun access token") };
  },
  async revoke_access_token(input, context) {
    const id = requiredInputString(input.id, "id");
    await requestLimrun(context, {
      method: "DELETE",
      baseUrl: tokenServiceBaseUrl,
      path: `/v1/access_tokens/${encodePathSegment(id)}`,
    });
    return { id, revoked: true };
  },

  list_ios_snapshots: (input, context) => listSnapshots("ios_snapshots", input, context),
  get_ios_snapshot: (input, context) => getSnapshot("ios_snapshots", input, context),
  delete_ios_snapshot: (input, context) => deleteSnapshot("ios_snapshots", input, context),
  list_xcode_snapshots: (input, context) => listSnapshots("xcode_snapshots", input, context),
  get_xcode_snapshot: (input, context) => getSnapshot("xcode_snapshots", input, context),
  delete_xcode_snapshot: (input, context) => deleteSnapshot("xcode_snapshots", input, context),
  list_gradle_snapshots: (input, context) => listSnapshots("gradle_snapshots", input, context),
  get_gradle_snapshot: (input, context) => getSnapshot("gradle_snapshots", input, context),
  delete_gradle_snapshot: (input, context) => deleteSnapshot("gradle_snapshots", input, context),

  async create_secret(input, context) {
    const { payload } = await requestLimrun(context, {
      method: "POST",
      path: "/v1/secrets",
      body: compactObject({
        name: requiredInputString(input.name, "name"),
        type: requiredInputString(input.type, "type"),
        metadata: optionalRecord(input.metadata),
      }),
    });
    return { secret: requiredResponseRecord(payload, "Limrun secret") };
  },
  async list_secrets(input, context) {
    const limit = optionalInteger(input.limit);
    const offset = optionalInteger(input.offset);
    const { payload } = await requestLimrun(context, {
      method: "GET",
      path: await organizationPath("secrets", input, context),
      query: {
        nameFilter: optionalString(input.nameFilter),
        limit: limit === undefined ? undefined : String(limit),
        offset: offset === undefined ? undefined : String(offset),
      },
    });
    return requiredResponseRecord(payload, "Limrun secret list");
  },
  async get_secret(input, context) {
    const { payload } = await requestLimrun(context, { method: "GET", path: await secretPath(input, context) });
    return { secret: requiredResponseRecord(payload, "Limrun secret") };
  },
  async update_secret(input, context) {
    const metadata = optionalRecord(input.metadata);
    if (!metadata) throw providerInputError("metadata is required");
    const secretId = requiredInputString(input.secretId, "secretId");
    const { payload } = await requestLimrun(context, {
      method: "PATCH",
      path: `/v1/secrets/${encodePathSegment(secretId)}`,
      body: { metadata },
    });
    return { secret: requiredResponseRecord(payload, "Limrun secret") };
  },
  async delete_secret(input, context) {
    await requestLimrun(context, { method: "DELETE", path: await secretPath(input, context) });
    return { secretId: requiredInputString(input.secretId, "secretId"), deleted: true };
  },
  async set_secret_value(input, context) {
    const secretId = requiredInputString(input.secretId, "secretId");
    // The field name keeps the value out of the run audit, which redacts inputs by key.
    const bytes = new TextEncoder().encode(optionalRawString(input.secretValue) ?? "");
    if (bytes.byteLength === 0 || bytes.byteLength > maxSecretValueBytes) {
      throw providerInputError("secretValue must contain between 1 byte and 64 KiB");
    }
    const { payload } = await requestLimrun(context, {
      method: "POST",
      path: "/v1/secrets/access_tokens",
      body: { target: secretId, action: "write" },
    });
    const grant = requiredResponseRecord(payload, "Limrun secret storage grant");
    const resource = requiredResponseString(grant.resource, "Limrun secret storage resource");
    // The grant names where the value goes; refuse one that points anywhere but this secret.
    if (grant.action !== "write" || !secretStorageResource.test(resource) || !resource.endsWith(`/${secretId}`)) {
      throw providerResponseError("Limrun returned a storage grant that does not match the secret");
    }
    const storageToken = requiredResponseString(grant.accessToken, "Limrun secret storage token");
    await addSecretVersion(resource, storageToken, bytes, context);
    return { secretId, written: true };
  },
};

/** Flatten the nested time bounds into the bracketed query keys the analytics endpoints read. */
function analyticsQuery(input: Record<string, unknown>): Record<string, string | undefined> {
  const startedAt = optionalRecord(input.startedAt);
  const stoppedAt = optionalRecord(input.stoppedAt);
  return {
    "from": optionalString(input.from),
    "to": optionalString(input.to),
    "startedAt[gte]": optionalString(startedAt?.gte),
    "startedAt[lte]": optionalString(startedAt?.lte),
    "stoppedAt[gte]": optionalString(stoppedAt?.gte),
    "stoppedAt[lte]": optionalString(stoppedAt?.lte),
    "labels": optionalString(input.labels),
    "region": optionalString(input.region),
    "timezone": optionalString(input.timezone),
  };
}

async function listSnapshots(
  collection: LimrunSnapshotCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const limit = optionalInteger(input.limit);
  const offset = optionalInteger(input.offset);
  const { payload } = await requestLimrun(context, {
    method: "GET",
    path: await organizationPath(collection, input, context),
    query: {
      prefix: optionalString(input.prefix),
      limit: limit === undefined ? undefined : String(limit),
      offset: offset === undefined ? undefined : String(offset),
    },
  });
  return requiredResponseRecord(payload, "Limrun snapshot list");
}

async function getSnapshot(
  collection: LimrunSnapshotCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  const { payload } = await requestLimrun(context, {
    method: "GET",
    path: await snapshotPath(collection, input, context),
  });
  return { snapshot: requiredResponseRecord(payload, "Limrun snapshot") };
}

async function deleteSnapshot(
  collection: LimrunSnapshotCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<unknown> {
  await requestLimrun(context, { method: "DELETE", path: await snapshotPath(collection, input, context) });
  return { key: requiredInputString(input.key, "key"), deleted: true };
}

async function snapshotPath(
  collection: LimrunSnapshotCollection,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<string> {
  const key = requiredInputString(input.key, "key");
  return `${await organizationPath(collection, input, context)}/${encodePathSegment(key)}`;
}

async function secretPath(input: Record<string, unknown>, context: ApiKeyProviderContext): Promise<string> {
  const secretId = requiredInputString(input.secretId, "secretId");
  return `${await organizationPath("secrets", input, context)}/${encodePathSegment(secretId)}`;
}

async function organizationPath(
  resource: string,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<string> {
  const organizationId = await resolveLimrunOrganizationId(input, context);
  return `/v1/organizations/${encodePathSegment(organizationId)}/${resource}`;
}

async function addSecretVersion(
  resource: string,
  storageToken: string,
  bytes: Uint8Array,
  context: ApiKeyProviderContext,
): Promise<void> {
  await runProviderRequest({ signal: context.signal, label: "Limrun secret storage" }, async (signal) => {
    // The storage grant, not the API key, authorizes this hop.
    const response = await context.fetcher(`${secretStorageBaseUrl}/v1/${resource}:addVersion`, {
      method: "POST",
      headers: { "authorization": `Bearer ${storageToken}`, "content-type": "application/json" },
      body: JSON.stringify({ payload: { data: Buffer.from(bytes).toString("base64") } }),
      // The storage API never redirects; a 3xx is refused below rather than followed with the grant.
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      // Drain without surfacing the body: it can echo the storage resource and grant details.
      await readProviderErrorTextBody(response, "Limrun secret storage error response", signal);
      throw providerResponseError(`Limrun secret storage rejected the value with HTTP ${response.status}`);
    }
    await response.body?.cancel().catch(() => undefined);
  });
}
