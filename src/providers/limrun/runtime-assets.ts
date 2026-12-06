import type { ApiKeyProviderContext, ProviderActionHandlerSubset } from "../provider-executors.ts";
import type { LimrunActionHandler } from "./runtime.ts";

import { booleanString, compactObject, optionalInteger, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { readTransitFileInput } from "../provider-files.ts";
import {
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  readProviderErrorTextBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { requestLimrun } from "./runtime.ts";

const service = "limrun";

/** App archives run to hundreds of megabytes, so the byte upload gets its own budget. */
const assetUploadTimeoutMs = 300_000;

export const limrunAssetHandlers: ProviderActionHandlerSubset<typeof service, LimrunActionHandler> = {
  async list_assets(input, context) {
    const limit = optionalInteger(input.limit);
    const { payload } = await requestLimrun(context, {
      method: "GET",
      path: "/v1/assets",
      query: {
        nameFilter: optionalString(input.nameFilter),
        namePrefixFilter: optionalString(input.namePrefixFilter),
        kindFilter: optionalString(input.kindFilter),
        includeAppStore: booleanString(input.includeAppStore),
        includeDownloadUrl: booleanString(input.includeDownloadUrl),
        includeUploadUrl: booleanString(input.includeUploadUrl),
        limit: limit === undefined ? undefined : String(limit),
      },
    });
    if (!Array.isArray(payload)) throw providerResponseError("Limrun asset list must be an array");
    return { assets: payload };
  },
  async get_asset(input, context) {
    const { payload } = await requestLimrun(context, {
      method: "GET",
      path: assetPath(input),
      query: {
        includeDownloadUrl: booleanString(input.includeDownloadUrl),
        includeUploadUrl: booleanString(input.includeUploadUrl),
      },
    });
    return { asset: requiredResponseRecord(payload, "Limrun asset") };
  },
  async get_or_create_asset(input, context) {
    return { asset: await getOrCreateAsset(requiredInputString(input.name, "name"), input, context) };
  },
  async update_asset(input, context) {
    const body = compactObject({
      displayName: optionalString(input.displayName),
      bundleIdentifier: optionalString(input.bundleIdentifier),
      shortVersion: optionalString(input.shortVersion),
      buildVersion: optionalString(input.buildVersion),
      deeplink: optionalString(input.deeplink),
      targetSdk: optionalString(input.targetSdk),
      ttl: optionalString(input.ttl),
    });
    if (Object.keys(body).length === 0) throw providerInputError("At least one field to update is required");
    await requestLimrun(context, { method: "PATCH", path: assetPath(input), body });
    return { assetId: requiredInputString(input.assetId, "assetId"), updated: true };
  },
  async delete_asset(input, context) {
    await requestLimrun(context, { method: "DELETE", path: assetPath(input) });
    return { assetId: requiredInputString(input.assetId, "assetId"), deleted: true };
  },
  async get_asset_upload_urls(input, context) {
    const { payload } = await requestLimrun(context, { method: "GET", path: `${assetPath(input)}/upload_urls` });
    return { uploadUrls: requiredResponseRecord(payload, "Limrun asset upload URLs") };
  },
  async upload_asset(input, context) {
    const file = await readTransitFileInput(input.file, context);
    const asset = await getOrCreateAsset(optionalString(input.name) ?? file.name, input, context);
    const uploadUrl = requiredResponseString(asset.signedUploadUrl, "Limrun asset upload URL");
    await runProviderRequest(
      { signal: context.signal, label: "Limrun asset upload", timeoutMs: assetUploadTimeoutMs },
      async (signal) => {
        // The signed URL carries its own authorization, so the API key never reaches the storage host.
        const response = await context.fetcher(uploadUrl, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: file.file,
          signal,
        });
        if (!response.ok) {
          const detail = await readProviderErrorTextBody(response, "Limrun asset upload error response", signal);
          throw new ProviderRequestError(
            502,
            `Limrun asset storage rejected the upload with HTTP ${response.status}`,
            detail,
          );
        }
        await response.body?.cancel().catch(() => undefined);
      },
    );
    return {
      asset: compactObject({
        id: asset.id,
        name: asset.name,
        kind: asset.kind,
        platform: asset.platform,
        expiresAt: asset.expiresAt,
      }),
      sizeBytes: file.sizeBytes,
      uploaded: true,
    };
  },
};

async function getOrCreateAsset(
  name: string,
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<Record<string, unknown>> {
  const { payload } = await requestLimrun(context, {
    method: "PUT",
    path: "/v1/assets",
    body: compactObject({
      name,
      kind: optionalString(input.kind),
      platform: optionalString(input.platform),
      ttl: optionalString(input.ttl),
      displayName: optionalString(input.displayName),
      bundleIdentifier: optionalString(input.bundleIdentifier),
      shortVersion: optionalString(input.shortVersion),
      buildVersion: optionalString(input.buildVersion),
      deeplink: optionalString(input.deeplink),
    }),
  });
  return requiredResponseRecord(payload, "Limrun asset");
}

function assetPath(input: Record<string, unknown>): string {
  return `/v1/assets/${encodePathSegment(requiredInputString(input.assetId, "assetId"))}`;
}
