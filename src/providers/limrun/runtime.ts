import type { CredentialValidationResult, CredentialValidatorOptions } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";

import { compactObject, optionalRecord, optionalString, optionalStringArray } from "../../core/cast.ts";
import {
  providerInputError,
  ProviderRequestError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const limrunApiBaseUrl = "https://api.limrun.com";

const identityPath = "/v1/whoami";

export type LimrunActionHandler = ProviderRuntimeHandler<ApiKeyProviderContext>;

type LimrunPhase = "validate" | "execute";

export interface LimrunRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /** Another Limrun service origin, such as the token service; defaults to the control plane. */
  baseUrl?: string;
  query?: Record<string, string | undefined>;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  /** Deliberate budget for calls that block on the provider, such as a create that waits for readiness. */
  timeoutMs?: number;
  phase?: LimrunPhase;
}

export interface LimrunResponse {
  /** Parsed JSON body, or `null` when the endpoint answers without one. */
  payload: unknown;
  /** Version tag of a live instance, as the `If-Match` value an update needs. */
  etag: string | null;
}

/**
 * Send one authenticated JSON request to a Limrun service.
 */
export async function requestLimrun(context: ApiKeyProviderContext, request: LimrunRequest): Promise<LimrunResponse> {
  const url = new URL(request.path, request.baseUrl ?? limrunApiBaseUrl);
  if (request.query) setSearchParams(url, request.query);
  const headers = new Headers({
    "accept": "application/json",
    "user-agent": providerUserAgent,
    ...request.headers,
    "authorization": `Bearer ${context.apiKey}`,
  });
  if (request.body) headers.set("content-type", "application/json");
  return runProviderRequest(
    { signal: context.signal, label: "Limrun", timeoutMs: request.timeoutMs },
    async (signal) => {
      const response = await context.fetcher(url, {
        method: request.method,
        headers,
        body: request.body ? JSON.stringify(request.body) : undefined,
        signal,
      });
      if (!response.ok) {
        throw await readLimrunError(response, request.phase ?? "execute", signal);
      }
      const payload = await readProviderJsonBody(response, {
        emptyBody: null,
        invalidJsonMessage: "Limrun returned malformed JSON",
      });
      return { payload, etag: response.headers.get("etag") };
    },
  );
}

/**
 * Read the caller's identity, which names the organization and the permissions the key holds.
 */
export async function readLimrunIdentity(
  context: ApiKeyProviderContext,
  phase: LimrunPhase = "execute",
): Promise<Record<string, unknown>> {
  const { payload } = await requestLimrun(context, { method: "GET", path: identityPath, phase });
  return requiredResponseRecord(payload, "Limrun identity");
}

/**
 * Resolve the organization an organization-scoped endpoint needs: the caller's choice, or the one the key belongs to.
 */
export async function resolveLimrunOrganizationId(
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
): Promise<string> {
  const explicit = optionalString(input.organizationId);
  if (explicit) return explicit;
  const organizationId = readOrganizationId(await readLimrunIdentity(context));
  if (!organizationId) {
    throw providerInputError("organizationId is required because this credential is not bound to one organization");
  }
  return organizationId;
}

/**
 * Validate a key against the identity endpoint, which creates nothing and bills nothing.
 */
export async function validateLimrunCredential(
  input: { apiKey: string },
  options: CredentialValidatorOptions,
): Promise<CredentialValidationResult> {
  const identity = await readLimrunIdentity(
    { apiKey: input.apiKey, fetcher: options.fetcher, signal: options.signal },
    "validate",
  );
  const organizationId = readOrganizationId(identity);
  const credentialId = optionalString(identity.credentialId);
  return {
    profile: {
      accountId: organizationId ?? credentialId ?? "limrun-api-key",
      displayName: optionalString(optionalRecord(identity.organization)?.displayName) ?? "Limrun API Key",
    },
    grantedScopes: optionalStringArray(identity.permissions),
    metadata: compactObject({
      apiBaseUrl: limrunApiBaseUrl,
      validationEndpoint: identityPath,
      organizationId,
      credentialId,
      expiresAt: optionalString(identity.expiresAt),
    }),
  };
}

function readOrganizationId(identity: Record<string, unknown>): string | undefined {
  return (
    optionalString(optionalRecord(identity.organization)?.id) ??
    optionalString(optionalRecord(optionalRecord(identity.user)?.defaultOrganization)?.id)
  );
}

async function readLimrunError(
  response: Response,
  phase: LimrunPhase,
  signal: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "Limrun", signal);
  // Errors are a JSON message envelope, except a few gateway checks that answer in plain text.
  const message =
    optionalString(optionalRecord(payload)?.message) ??
    optionalString(payload) ??
    `Limrun request failed with HTTP ${response.status}`;
  // A rejected key while connecting is a form error, not a reconnect prompt.
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
