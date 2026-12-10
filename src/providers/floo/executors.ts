import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { compactObject, optionalBoolean, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerResponseError,
  providerUserAgent,
  ProviderRequestError,
  requiredInputString,
} from "../provider-runtime.ts";

const service = "floo";
const flooApiBaseUrl = "https://api.getfloo.com";
const flooValidationPath = "/v1/auth/whoami";

type FlooRequestPhase = "validate" | "execute";

type FlooActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export const flooActionHandlers: ProviderActionHandlers<"floo", FlooActionHandler> = {
  async list_orgs(_input, context) {
    const payload = await flooRequestJson(context, { path: "/v1/orgs", phase: "execute" });
    const record = requireObjectPayload(payload, "floo list orgs response");
    return compactObject({
      orgs: requireArrayPayload(record.orgs, "floo list orgs response"),
      total: record.total,
    });
  },

  async list_apps(input, context) {
    const payload = await flooRequestJson(context, {
      path: "/v1/apps",
      query: buildQueryParams({ page: input.page, per_page: input.per_page }),
      phase: "execute",
    });
    const record = requireObjectPayload(payload, "floo list apps response");
    return compactObject({
      apps: requireArrayPayload(record.apps, "floo list apps response"),
      total: record.total,
      page: record.page,
      per_page: record.per_page,
    });
  },

  async get_app(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    const payload = await flooRequestJson(context, {
      path: `/v1/apps/${encodePathSegment(appId)}`,
      phase: "execute",
    });
    return { app: requireObjectPayload(payload, "floo get app response") };
  },

  async list_deploys(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    const payload = await flooRequestJson(context, {
      path: `/v1/apps/${encodePathSegment(appId)}/deploys`,
      query: buildQueryParams({ page: input.page, per_page: input.per_page }),
      phase: "execute",
    });
    const record = requireObjectPayload(payload, "floo list deploys response");
    return compactObject({
      deploys: requireArrayPayload(record.deploys, "floo list deploys response"),
      total: record.total,
      page: record.page,
      per_page: record.per_page,
    });
  },

  async create_deploy(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    const payload = await flooRequestJson(context, {
      method: "POST",
      path: `/v1/apps/${encodePathSegment(appId)}/deploys`,
      body: compactObject({
        branch: optionalString(input.branch),
        commit_sha: optionalString(input.commit_sha),
        ref: optionalString(input.ref),
        env: optionalString(input.env),
        rebuild: optionalBoolean(input.rebuild),
        skip_migrations: optionalBoolean(input.skip_migrations),
      }),
      phase: "execute",
    });
    return { deploy: requireObjectPayload(payload, "floo create deploy response") };
  },

  async get_logs(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    const payload = await flooRequestJson(context, {
      path: `/v1/apps/${encodePathSegment(appId)}/logs`,
      query: buildQueryParams({
        limit: input.limit,
        severity: input.severity,
        service: input.service,
        search: input.search,
        env: input.env,
        cursor: input.cursor,
      }),
      phase: "execute",
    });
    const record = requireObjectPayload(payload, "floo get logs response");
    return compactObject({
      logs: requireArrayPayload(record.logs, "floo get logs response"),
      total: record.total,
      app_name: record.app_name,
      limit: record.limit,
      next_cursor: record.next_cursor,
      has_more: record.has_more,
    });
  },

  async set_env_var(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    const payload = await flooRequestJson(context, {
      method: "POST",
      path: `/v1/apps/${encodePathSegment(appId)}/env`,
      body: compactObject({
        key: requiredInputString(input.key, "key"),
        value: requiredInputString(input.value, "value"),
        is_secret: optionalBoolean(input.is_secret),
      }),
      phase: "execute",
    });
    return { env_var: requireObjectPayload(payload, "floo set env var response") };
  },

  async rollback_app(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    const payload = await flooRequestJson(context, {
      method: "POST",
      path: `/v1/apps/${encodePathSegment(appId)}/rollback`,
      body: { deploy_id: requiredInputString(input.deploy_id, "deploy_id") },
      phase: "execute",
    });
    return { deploy: requireObjectPayload(payload, "floo rollback response") };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, flooActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: flooApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = await flooRequestJson(
      { apiKey: input.apiKey, fetcher, signal },
      { path: flooValidationPath, phase: "validate" },
    );
    const whoami = requireObjectPayload(payload, "floo whoami validation response");
    const userId = optionalString(whoami.user_id);
    const email = optionalString(whoami.email);
    return {
      profile: {
        accountId: userId ?? email ?? "api_key",
        displayName: optionalString(whoami.name) ?? email ?? "Floo API Key",
      },
      metadata: compactObject({
        apiBaseUrl: flooApiBaseUrl,
        validationEndpoint: flooValidationPath,
        email,
      }),
    };
  },
};

async function flooRequestJson(
  context: Pick<ApiKeyProviderContext, "apiKey" | "fetcher" | "signal">,
  input: {
    path: string;
    phase: FlooRequestPhase;
    method?: "GET" | "POST";
    query?: URLSearchParams;
    body?: unknown;
  },
): Promise<unknown> {
  let response: Response;
  try {
    response = await context.fetcher(buildFlooUrl(input.path, input.query), {
      method: input.method ?? "GET",
      headers: buildFlooHeaders(context.apiKey, input.body !== undefined),
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      signal: context.signal,
    });
  } catch (error) {
    throw new ProviderRequestError(
      502,
      error instanceof Error ? `floo request failed: ${error.message}` : "floo request failed",
    );
  }

  const payload = await readFlooPayload(response);
  if (!response.ok) {
    throw createFlooError(response, payload, input.phase);
  }
  return payload;
}

function buildFlooUrl(path: string, query?: URLSearchParams): URL {
  const normalizedPath = path.startsWith("/") ? path.slice(1) : path;
  const url = new URL(normalizedPath, `${flooApiBaseUrl}/`);
  if (query && query.size > 0) {
    url.search = query.toString();
  }
  return url;
}

function buildFlooHeaders(apiKey: string, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "accept": "application/json",
    "authorization": `Bearer ${apiKey}`,
    "user-agent": providerUserAgent,
  };
  if (hasBody) {
    headers["content-type"] = "application/json";
  }
  return headers;
}

function buildQueryParams(input: Record<string, unknown>): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    query.set(key, String(value));
  }
  return query;
}

async function readFlooPayload(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => "");
  if (!text.trim()) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    if (response.ok) {
      throw providerResponseError("invalid floo JSON response");
    }
    return text;
  }
}

function createFlooError(response: Response, payload: unknown, phase: FlooRequestPhase): ProviderRequestError {
  const message = extractFlooErrorMessage(payload) ?? response.statusText ?? "floo request failed";
  if (response.status === 429) {
    return new ProviderRequestError(429, message, payload);
  }
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  if (phase === "execute" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(response.status, message, payload);
  }
  if ([400, 404, 422].includes(response.status)) {
    return new ProviderRequestError(400, message, payload);
  }
  if (response.status >= 500) {
    return new ProviderRequestError(502, message, payload);
  }
  return new ProviderRequestError(response.status || 502, message, payload);
}

function extractFlooErrorMessage(payload: unknown): string | undefined {
  if (typeof payload === "string" && payload.trim()) {
    return payload;
  }
  const record = optionalRecord(payload);
  const error = optionalRecord(record?.error);
  return optionalString(error?.message) ?? optionalString(record?.message) ?? optionalString(record?.detail);
}

function requireArrayPayload(payload: unknown, context: string): Record<string, unknown>[] {
  if (!Array.isArray(payload)) {
    throw providerResponseError(`invalid ${context}`);
  }
  return payload.map((item) => requireObjectPayload(item, context));
}

function requireObjectPayload(payload: unknown, context: string): Record<string, unknown> {
  const record = optionalRecord(payload);
  if (!record) {
    throw providerResponseError(`invalid ${context}`);
  }
  return record;
}
