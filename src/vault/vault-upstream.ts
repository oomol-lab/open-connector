import type { ProviderFetch } from "../providers/provider-runtime.ts";
import type {
  DopplerUpstreamConfig,
  InfisicalUpstreamConfig,
  VaultKeyMetadata,
  VaultScope,
  VaultSecretValue,
  VaultUpstreamConfig,
} from "./vault-types.ts";

import { optionalRecord, optionalString } from "../core/cast.ts";
import { ExecutionError } from "../core/execution-error.ts";
import { assertPublicHttpUrl, encodePathSegment, readBoundedResponseBytes } from "../core/request.ts";
import {
  createProviderTimeout,
  isAbortLikeError,
  providerFetch,
  providerUserAgent,
} from "../providers/provider-runtime.ts";
import { computeSecretHint } from "./vault-types.ts";

export const DEFAULT_INFISICAL_BASE_URL = "https://us.infisical.com";
export const DEFAULT_DOPPLER_BASE_URL = "https://api.doppler.com";

const maxUpstreamResponseBytes = 4 * 1024 * 1024;

/**
 * Validate and normalize an external vault upstream base URL.
 * Enforces HTTPS and public-only hosts via the shared SSRF guard so service tokens and secrets
 * can never be redirected or sent to loopback, link-local, metadata, or plaintext HTTP endpoints.
 */
export function normalizeUpstreamBaseUrl(rawUrl: string | undefined, defaultUrl: string): string {
  const candidate = rawUrl?.trim() ? rawUrl.trim().replace(/\/+$/, "") : defaultUrl;
  const parsed = assertPublicHttpUrl(candidate, {
    fieldName: "Upstream vault baseUrl",
    createError: (message) => new ExecutionError("invalid_input", message, "invalid_input"),
  });
  if (parsed.protocol !== "https:") {
    throw new ExecutionError("invalid_input", "Upstream vault baseUrl must use HTTPS.", "invalid_input");
  }
  if (parsed.search || parsed.hash) {
    throw new ExecutionError(
      "invalid_input",
      "Upstream vault baseUrl must not include query parameters or fragments.",
      "invalid_input",
    );
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export async function listUpstreamKeys(
  scope: VaultScope,
  config: VaultUpstreamConfig,
  updatedAtFallback: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal } = {},
): Promise<VaultKeyMetadata[]> {
  if (config.provider === "infisical") {
    return listInfisicalKeys(scope, config, updatedAtFallback, options);
  }
  return listDopplerKeys(scope, config, updatedAtFallback, options);
}

export async function getUpstreamSecret(
  scope: VaultScope,
  name: string,
  config: VaultUpstreamConfig,
  updatedAtFallback: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal } = {},
): Promise<VaultSecretValue | undefined> {
  if (config.provider === "infisical") {
    return getInfisicalSecret(scope, name, config, updatedAtFallback, options);
  }
  return getDopplerSecret(scope, name, config, updatedAtFallback, options);
}

async function listInfisicalKeys(
  scope: VaultScope,
  config: InfisicalUpstreamConfig,
  updatedAtFallback: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
): Promise<VaultKeyMetadata[]> {
  const url = new URL(`${config.baseUrl}/api/v3/secrets/raw`);
  url.searchParams.set("workspaceId", config.workspaceId);
  url.searchParams.set("environment", config.environment);
  url.searchParams.set("secretPath", config.secretPath || "/");
  url.searchParams.set("viewSecretValue", "false");

  const payload = await fetchUpstreamJson("Infisical", url.toString(), config.serviceToken, options);
  const secrets = Array.isArray(payload.secrets) ? payload.secrets : [];
  const items: VaultKeyMetadata[] = [];
  for (const entry of secrets) {
    const record = optionalRecord(entry);
    const name = optionalString(record?.secretKey);
    if (!name) continue;
    const rawValue = optionalString(record?.secretValue);
    const description = optionalString(record?.secretComment);
    items.push({
      name,
      scope,
      folder: "",
      provider: "infisical",
      updated_at: optionalString(record?.updatedAt) ?? updatedAtFallback,
      hint: rawValue ? computeSecretHint(rawValue) : "••••",
      description,
    });
  }
  return items;
}

async function getInfisicalSecret(
  scope: VaultScope,
  name: string,
  config: InfisicalUpstreamConfig,
  updatedAtFallback: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
): Promise<VaultSecretValue | undefined> {
  const url = new URL(`${config.baseUrl}/api/v3/secrets/raw/${encodePathSegment(name)}`);
  url.searchParams.set("workspaceId", config.workspaceId);
  url.searchParams.set("environment", config.environment);
  url.searchParams.set("secretPath", config.secretPath || "/");
  url.searchParams.set("expandSecretReferences", "true");

  const payload = await fetchUpstreamJson("Infisical", url.toString(), config.serviceToken, options, {
    allowNotFound: true,
  });
  if (!payload) {
    return undefined;
  }
  const secret = optionalRecord(payload.secret);
  const value = typeof secret?.secretValue === "string" ? secret.secretValue : undefined;
  if (value === undefined) {
    throw new ExecutionError("vault_upstream_error", "Infisical returned an unexpected secret payload.", "upstream");
  }
  return {
    name: optionalString(secret?.secretKey) ?? name,
    scope,
    value,
    provider: "infisical",
    updated_at: optionalString(secret?.updatedAt) ?? updatedAtFallback,
    hint: computeSecretHint(value),
  };
}

async function listDopplerKeys(
  scope: VaultScope,
  config: DopplerUpstreamConfig,
  updatedAtFallback: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
): Promise<VaultKeyMetadata[]> {
  const url = new URL(`${config.baseUrl}/v3/configs/config/secrets/names`);
  if (config.project) url.searchParams.set("project", config.project);
  if (config.config) url.searchParams.set("config", config.config);

  const payload = await fetchUpstreamJson("Doppler", url.toString(), config.serviceToken, options);
  const names = Array.isArray(payload.names) ? payload.names : [];
  const items: VaultKeyMetadata[] = [];
  for (const entry of names) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    items.push({
      name: entry,
      scope,
      folder: "",
      provider: "doppler",
      updated_at: updatedAtFallback,
      hint: "••••",
    });
  }
  return items;
}

async function getDopplerSecret(
  scope: VaultScope,
  name: string,
  config: DopplerUpstreamConfig,
  updatedAtFallback: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
): Promise<VaultSecretValue | undefined> {
  const url = new URL(`${config.baseUrl}/v3/configs/config/secret`);
  url.searchParams.set("name", name);
  if (config.project) url.searchParams.set("project", config.project);
  if (config.config) url.searchParams.set("config", config.config);

  const payload = await fetchUpstreamJson("Doppler", url.toString(), config.serviceToken, options, {
    allowNotFound: true,
  });
  if (!payload) {
    return undefined;
  }
  const valueRecord = optionalRecord(payload.value);
  const computed = typeof valueRecord?.computed === "string" ? valueRecord.computed : undefined;
  const raw = typeof valueRecord?.raw === "string" ? valueRecord.raw : undefined;
  const direct = typeof payload.value === "string" ? payload.value : undefined;
  const value = computed ?? raw ?? direct;
  if (value === undefined) {
    throw new ExecutionError("vault_upstream_error", "Doppler returned an unexpected secret payload.", "upstream");
  }
  return {
    name: optionalString(payload.name) ?? name,
    scope,
    value,
    provider: "doppler",
    updated_at: updatedAtFallback,
    hint: computeSecretHint(value),
  };
}

async function fetchUpstreamJson(
  label: "Infisical" | "Doppler",
  url: string,
  serviceToken: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
  behavior: { allowNotFound: true },
): Promise<Record<string, unknown> | undefined>;
async function fetchUpstreamJson(
  label: "Infisical" | "Doppler",
  url: string,
  serviceToken: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
  behavior?: { allowNotFound?: false },
): Promise<Record<string, unknown>>;
async function fetchUpstreamJson(
  label: "Infisical" | "Doppler",
  url: string,
  serviceToken: string,
  options: { fetcher?: ProviderFetch; signal?: AbortSignal },
  behavior: { allowNotFound?: boolean } = {},
): Promise<Record<string, unknown> | undefined> {
  const fetcher = options.fetcher ?? providerFetch;
  const timeout = createProviderTimeout(options.signal);
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: {
        "accept": "application/json",
        "authorization": `Bearer ${serviceToken}`,
        "user-agent": providerUserAgent,
      },
      signal: timeout.signal,
    });
    if (response.status === 404 && behavior.allowNotFound) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      // Never echo upstream error bodies — they may reflect tokens or secret paths.
      throw new ExecutionError(
        "vault_upstream_error",
        `${label} upstream request failed with HTTP ${response.status}.`,
        response.status === 401 || response.status === 403 ? "upstream" : "upstream",
      );
    }
    const bytes = await readBoundedResponseBytes(response, {
      maxBytes: maxUpstreamResponseBytes,
      fieldName: `${label} upstream response`,
      createError: (message) => new ExecutionError("vault_upstream_error", message, "upstream"),
      signal: timeout.signal,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      throw new ExecutionError("vault_upstream_error", `${label} upstream returned invalid JSON.`, "upstream");
    }
    const record = optionalRecord(parsed);
    if (!record) {
      throw new ExecutionError("vault_upstream_error", `${label} upstream returned an invalid payload.`, "upstream");
    }
    return record;
  } catch (error) {
    if (error instanceof ExecutionError) {
      throw error;
    }
    if (isAbortLikeError(error)) {
      throw new ExecutionError("vault_upstream_error", `${label} upstream request timed out.`, "timeout");
    }
    throw new ExecutionError("vault_upstream_error", `${label} upstream request failed.`, "upstream");
  } finally {
    timeout.cleanup();
  }
}
