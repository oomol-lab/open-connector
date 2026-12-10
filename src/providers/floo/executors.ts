import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { compactObject, optionalBoolean, optionalRecord, optionalString, optionalRawString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  providerResponseError,
  providerInputError,
  providerUserAgent,
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  readProviderTextBody,
  parseProviderJsonBodyText,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "floo";
const flooApiBaseUrl = "https://api.getfloo.com";
const flooValidationPath = "/v1/auth/whoami";

type FlooActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export const flooActionHandlers: ProviderActionHandlers<"floo", FlooActionHandler> = {
  async list_orgs(_input, context) {
    const payload = await flooRequestJson(context, { path: "/v1/orgs" });
    const record = requiredResponseRecord(payload, "floo list orgs response");
    return compactObject({
      orgs: requireArrayPayload(record.orgs, "floo list orgs response"),
      total: record.total,
    });
  },

  async list_apps(input, context) {
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      path: "/v1/apps",
      query: buildQueryParams({ page: input.page, per_page: input.per_page }),
    });
    const record = requiredResponseRecord(payload, "floo list apps response");
    return compactObject({
      apps: requireArrayPayload(record.apps, "floo list apps response"),
      total: record.total,
      page: record.page,
      per_page: record.per_page,
    });
  },

  async get_app(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    if (appId === "." || appId === "..") throw providerInputError("app_id must not be a dot path segment");
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      path: `/v1/apps/${encodePathSegment(appId)}`,
    });
    return { app: requiredResponseRecord(payload, "floo get app response") };
  },

  async list_deploys(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    if (appId === "." || appId === "..") throw providerInputError("app_id must not be a dot path segment");
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      path: `/v1/apps/${encodePathSegment(appId)}/deploys`,
      query: buildQueryParams({
        page: input.page,
        per_page: input.per_page,
        limit: input.limit,
        cursor: input.cursor,
        service_id: input.service_id,
        env: input.env,
        commit_sha: input.commit_sha,
        include_build_logs: input.include_build_logs,
      }),
    });
    const record = requiredResponseRecord(payload, "floo list deploys response");
    return compactObject({
      ...record,
      deploys: requireArrayPayload(record.deploys, "floo list deploys response"),
      total: record.total,
      page: record.page,
      per_page: record.per_page,
    });
  },

  async create_deploy(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    if (appId === "." || appId === "..") throw providerInputError("app_id must not be a dot path segment");
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      method: "POST",
      path: `/v1/apps/${encodePathSegment(appId)}/deploys`,
      body: compactObject({
        framework: input.framework,
        services: input.services,
        branch: optionalString(input.branch),
        commit_sha: optionalString(input.commit_sha),
        ref: optionalString(input.ref),
        env: optionalString(input.env),
        rebuild: optionalBoolean(input.rebuild),
        skip_migrations: optionalBoolean(input.skip_migrations),
      }),
    });
    return { deploy: requiredResponseRecord(payload, "floo create deploy response") };
  },

  async get_logs(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    if (appId === "." || appId === "..") throw providerInputError("app_id must not be a dot path segment");
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      path: `/v1/apps/${encodePathSegment(appId)}/logs`,
      query: buildQueryParams({
        limit: input.limit,
        severity: input.severity,
        since: input.since,
        cron: input.cron,
        deployment: input.deployment,
        service: input.service,
        search: input.search,
        env: input.env,
        cursor: input.cursor,
      }),
    });
    const record = requiredResponseRecord(payload, "floo get logs response");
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
    if (typeof input.value !== "string") throw providerInputError("value must be a string");
    const appId = requiredInputString(input.app_id, "app_id");
    if (appId === "." || appId === "..") throw providerInputError("app_id must not be a dot path segment");
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      method: "POST",
      path: `/v1/apps/${encodePathSegment(appId)}/env`,
      query: buildQueryParams({ env: input.env, preview: input.preview }),
      body: compactObject({
        key: requiredInputString(input.key, "key"),
        value: input.value,
        service_id: input.service_id,
        allowed_hosts: input.allowed_hosts,
        is_secret: optionalBoolean(input.is_secret),
      }),
    });
    return { env_var: requiredResponseRecord(payload, "floo set env var response") };
  },

  async rollback_app(input, context) {
    const appId = requiredInputString(input.app_id, "app_id");
    if (appId === "." || appId === "..") throw providerInputError("app_id must not be a dot path segment");
    const payload = await flooRequestJson(context, {
      orgId: input.org_id,
      method: "POST",
      path: `/v1/apps/${encodePathSegment(appId)}/rollback`,
      body: { deploy_id: requiredInputString(input.deploy_id, "deploy_id") },
    });
    return { deploy: requiredResponseRecord(payload, "floo rollback response") };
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
    const payload = await flooRequestJson({ apiKey: input.apiKey, fetcher, signal }, { path: flooValidationPath });
    const whoami = requiredResponseRecord(payload, "floo whoami validation response");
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
    orgId?: unknown;
    method?: "GET" | "POST";
    query?: URLSearchParams;
    body?: unknown;
  },
): Promise<unknown> {
  return runProviderRequest({ label: "Floo", signal: context.signal }, async (signal) => {
    const headers = buildFlooHeaders(context.apiKey, input.body !== undefined);
    const orgId = optionalRawString(input.orgId);
    if (orgId) headers["X-Floo-Org-Id"] = orgId;
    const response = await context.fetcher(buildFlooUrl(input.path, input.query), {
      method: input.method ?? "GET",
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      signal,
    });
    const text = await readProviderTextBody(
      response,
      "Floo response",
      response.ok ? 16 * 1024 * 1024 : 64 * 1024,
      signal,
    );
    const payload = parseProviderJsonBodyText(text, {
      emptyBody: null,
      invalidJsonMessage: "Invalid Floo JSON response",
      invalidJsonFallback: response.ok ? undefined : (text) => text,
    });
    if (!response.ok) throw createFlooError(response, payload);
    return payload;
  });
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

function createFlooError(response: Response, payload: unknown): ProviderRequestError {
  const message = extractFlooErrorMessage(payload) ?? `Floo request failed with status ${response.status}`;
  return new ProviderRequestError(
    response.status,
    message,
    withRetryAfterSeconds(response, payload),
    response.status === 429 ? "rate_limited" : "provider_error",
  );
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
  return payload.map((item) => requiredResponseRecord(item, context));
}
