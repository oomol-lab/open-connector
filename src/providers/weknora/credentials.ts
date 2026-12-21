import type { CredentialValidationResult } from "../../core/types.ts";

import { compactObject, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import {
  runProviderRequest,
  ProviderRequestError,
  readProviderErrorBody,
  providerInputError,
  providerResponseError,
  requiredResponseRecord,
} from "../provider-runtime.ts";
import {
  buildWeKnoraHeaders,
  buildWeKnoraUrl,
  readWeKnoraError,
  createWeKnoraContext,
  requestWeKnoraJson,
} from "./runtime.ts";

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
  if (context.externalUserId) {
    // A default workspace can silently ignore external identity headers. Verify rejection of a missing token or oversized ID.
    const signed = Boolean(context.externalUserHmacSecret);
    await runProviderRequest({ label: "WeKnora", signal }, async (requestSignal) => {
      const headers = await buildWeKnoraHeaders(
        { ...context, externalUserId: signed ? undefined : "x".repeat(129), externalUserHmacSecret: undefined },
        "application/json",
        false,
      );
      const response = await fetcher(buildWeKnoraUrl(context.apiBaseUrl, validationEndpoint), {
        headers,
        signal: requestSignal,
        redirect: "manual",
      });
      if (response.status === 401) {
        const payload = optionalRecord(await readProviderErrorBody(response, "WeKnora", requestSignal));
        if (
          payload?.error ===
          (signed ? "Unauthorized: invalid external user token" : "Unauthorized: invalid external user id")
        )
          return;
        throw new ProviderRequestError(
          401,
          "WeKnora did not confirm the external user mode.",
          undefined,
          "provider_error",
        );
      }
      if (!response.ok) throw await readWeKnoraError(response, "validate", requestSignal);
      await response.body?.cancel();
      throw providerInputError(
        `WeKnora ignored the external identity. Use a workspace API key and enable ${signed ? "signed_token" : "direct"} mode.`,
      );
    });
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
