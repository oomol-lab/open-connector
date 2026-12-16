import type { CredentialValidationResult } from "../../core/types.ts";

import { compactObject, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { providerResponseError, requiredResponseRecord } from "../provider-runtime.ts";
import { createWeKnoraContext, requestWeKnoraJson } from "./runtime.ts";

const validationEndpoint = "/auth/me";

/** Validates a WeKnora API key against GET /api/v1/auth/me (open to any valid API key). */
export async function validateWeKnoraCredential(
  values: Record<string, string>,
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const context = createWeKnoraContext(values, apiKey, fetcher, signal);
  const envelope = requiredResponseRecord(
    await requestWeKnoraJson(context, validationEndpoint, { phase: "validate" }),
    "WeKnora auth identity",
  );
  if (envelope.success !== true) {
    throw providerResponseError("WeKnora auth response did not confirm an identity.");
  }
  const data = requiredResponseRecord(envelope.data, "WeKnora auth identity data");
  const user = optionalRecord(data.user);
  const tenant = optionalRecord(data.tenant);
  const host = new URL(context.apiBaseUrl).host;
  const tenantId = optionalInteger(tenant?.id);
  const resolvedTenantId = tenantId !== undefined && tenantId > 0 ? String(tenantId) : undefined;
  const tenantName = optionalString(tenant?.name);
  const userId = optionalString(user?.id);
  if (!resolvedTenantId && !userId) {
    throw providerResponseError("WeKnora auth response is missing a user or workspace identity.");
  }
  const username = optionalString(user?.username);
  const email = optionalString(user?.email);

  const baseAccountId = resolvedTenantId ? `weknora:${host}:tenant:${resolvedTenantId}` : `weknora:${host}:${userId}`;
  const accountId = context.externalUserId ? `${baseAccountId}:user:${context.externalUserId}` : baseAccountId;
  const baseDisplayName = tenantName ?? username ?? email ?? `WeKnora ${host}`;
  const displayName = context.externalUserId ? `${baseDisplayName} (${context.externalUserId})` : baseDisplayName;
  const externalUserAuthMode = context.externalUserHmacSecret
    ? "signed_token"
    : context.externalUserId
      ? "direct"
      : undefined;

  return {
    profile: { accountId, displayName },
    metadata: compactObject({
      baseUrl: context.apiBaseUrl,
      apiBaseUrl: context.apiBaseUrl,
      validationEndpoint,
      tenantId: context.tenantId,
      resolvedTenantId,
      tenantName,
      userId,
      username,
      externalUserId: context.externalUserId,
      externalUserAuthMode,
    }),
  };
}
