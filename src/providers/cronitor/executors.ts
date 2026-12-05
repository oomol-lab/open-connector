import type {
  CredentialValidators,
  ProviderExecutors,
  ProviderProxyExecutor,
  ProxyExecutionResult,
} from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { Buffer } from "node:buffer";
import { compactObject, optionalRecord, optionalString, requiredString } from "../../core/cast.ts";
import { requireApiKeyCredential } from "../provider-credentials.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  createProviderProxyUrl,
  normalizeProviderProxyHeaders,
  readProviderProxyErrorMessage,
  readProviderProxyResponse,
  toProviderProxyError,
} from "../provider-proxy.ts";
import {
  createProviderFetch,
  providerInputError,
  ProviderRequestError,
  providerUserAgent,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

const service = "cronitor";
const cronitorApiBaseUrl = "https://cronitor.io/api";
const cronitorApiVersion = "2025-11-28";

const cronitorFetch = createProviderFetch({ skipDnsValidation: true });

type CronitorPhase = "validate" | "execute";
type CronitorMethod = "GET" | "POST" | "PUT" | "DELETE";
type CronitorActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export const cronitorActionHandlers: ProviderActionHandlers<"cronitor", CronitorActionHandler> = {
  async list_monitors(_input, context) {
    const payload = await requestCronitorJson({ context, path: "/monitors", phase: "execute" });
    return { monitors: readMonitorsPayload(payload) };
  },
  async get_monitor(input, context) {
    const key = requiredString(input.key, "key", providerInputError);
    const payload = await requestCronitorJson({
      context,
      path: `/monitors/${encodeURIComponent(key)}`,
      phase: "execute",
    });
    return { monitor: requiredResponseRecord(payload, "Cronitor monitor response") };
  },
  async create_monitor(input, context) {
    const payload = await requestCronitorJson({
      context,
      path: "/monitors",
      method: "POST",
      body: buildMonitorMutationBody(input),
      phase: "execute",
    });
    return { monitor: requiredResponseRecord(payload, "Cronitor create monitor response") };
  },
  async update_monitor(input, context) {
    const key = requiredString(input.key, "key", providerInputError);
    const body = buildMonitorMutationBody(input);
    if (Object.keys(body).length <= 1) {
      throw new ProviderRequestError(400, "At least one monitor update field must be provided.");
    }
    // The collection PUT creates unknown keys, so check that the monitor exists first.
    await requestCronitorJson({ context, path: `/monitors/${encodeURIComponent(key)}`, phase: "execute" });
    const payload = await requestCronitorJson({
      context,
      path: "/monitors",
      method: "PUT",
      body: [body],
      phase: "execute",
    });
    const monitors = readMonitorsPayload(payload);
    const updated = monitors.find((monitor) => optionalString(optionalRecord(monitor)?.key) === key);
    if (updated === undefined) {
      throw new ProviderRequestError(502, "Cronitor update monitor response did not include the monitor");
    }
    return { monitor: requiredResponseRecord(updated, "Cronitor update monitor response") };
  },
  async delete_monitor(input, context) {
    const key = requiredString(input.key, "key", providerInputError);
    const payload = await requestCronitorJson({
      context,
      path: `/monitors/${encodeURIComponent(key)}`,
      method: "DELETE",
      phase: "execute",
    });
    return { deleted: true, ...compactObject({ monitor: optionalRecord(payload) }) };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, cronitorActionHandlers, {
  skipDnsValidation: true,
});

export const proxy: ProviderProxyExecutor = async (input, context): Promise<ProxyExecutionResult> => {
  try {
    const credential = await requireApiKeyCredential(context, service);
    const url = createProviderProxyUrl(cronitorApiBaseUrl, input.endpoint, input.query);
    const headers = normalizeProviderProxyHeaders(input.headers);
    headers.set("authorization", `Basic ${Buffer.from(`${credential.apiKey}:`, "utf8").toString("base64")}`);
    headers.set("cronitor-version", cronitorApiVersion);
    headers.set("user-agent", providerUserAgent);
    if (input.body !== undefined && !headers.has("content-type") && typeof input.body !== "string") {
      headers.set("content-type", "application/json");
    }

    const response = await cronitorFetch(url, {
      method: input.method,
      headers,
      body:
        input.body === undefined ? undefined : typeof input.body === "string" ? input.body : JSON.stringify(input.body),
      signal: context.signal,
    });
    if (!response.ok) {
      const text = await readProviderProxyErrorMessage(response, "");
      throw new ProviderRequestError(response.status, text || `provider request failed with HTTP ${response.status}`);
    }
    return { ok: true, response: await readProviderProxyResponse(response) };
  } catch (error) {
    return toProviderProxyError(error, "provider request failed");
  }
};

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const context: ApiKeyProviderContext = { apiKey: input.apiKey, fetcher, signal };
    const payload = await requestCronitorJson({ context, path: "/monitors", phase: "validate" });
    const monitors = readMonitorsPayload(payload);
    const firstMonitor = optionalRecord(monitors[0]);
    return {
      profile: {
        accountId: "cronitor",
        displayName: "Cronitor API Key",
      },
      metadata: compactObject({
        apiBaseUrl: cronitorApiBaseUrl,
        apiVersion: cronitorApiVersion,
        validationEndpoint: "/monitors",
        monitorCount: monitors.length,
        firstMonitorKey: optionalString(firstMonitor?.key),
        firstMonitorName: optionalString(firstMonitor?.name),
      }),
    };
  },
};

async function requestCronitorJson(input: {
  context: ApiKeyProviderContext;
  path: string;
  phase: CronitorPhase;
  method?: CronitorMethod;
  body?: unknown;
}): Promise<unknown> {
  return runProviderRequest({ signal: input.context.signal, label: "Cronitor" }, async (signal) => {
    const response = await input.context.fetcher(buildCronitorUrl(input.path), {
      method: input.method ?? "GET",
      headers: buildCronitorHeaders(input.context.apiKey, input.body !== undefined),
      signal,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    });
    const payload = await readCronitorPayload(response);
    if (!response.ok) {
      throw createCronitorError(response.status, payload, input.phase);
    }
    return payload;
  });
}

function buildCronitorUrl(path: string): URL {
  return new URL(path.replace(/^\/+/, ""), `${cronitorApiBaseUrl}/`);
}

function buildCronitorHeaders(apiKey: string, hasBody: boolean): Record<string, string> {
  return {
    "accept": "application/json",
    "authorization": `Basic ${Buffer.from(`${apiKey}:`, "utf8").toString("base64")}`,
    "cronitor-version": cronitorApiVersion,
    "user-agent": providerUserAgent,
    ...(hasBody ? { "content-type": "application/json" } : {}),
  };
}

async function readCronitorPayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim() === "") {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderRequestError(502, "Cronitor returned invalid JSON");
  }
}

function createCronitorError(status: number, payload: unknown, phase: CronitorPhase): ProviderRequestError {
  const message = extractCronitorErrorMessage(payload) ?? `Cronitor request failed with status ${status}`;
  if (phase === "validate" && status >= 400 && status < 500) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(status, message, payload);
}

function extractCronitorErrorMessage(payload: unknown): string | undefined {
  if (typeof payload === "string" && payload.trim() !== "") return payload.trim();
  const record = optionalRecord(payload);
  const error = optionalRecord(record?.error);
  return (
    optionalString(error?.message) ??
    optionalString(record?.detail) ??
    optionalString(record?.message) ??
    firstStringArrayValue(record)
  );
}

function firstStringArrayValue(record: Record<string, unknown> | undefined): string | undefined {
  if (!record) return undefined;
  for (const value of Object.values(record)) {
    if (Array.isArray(value) && optionalString(value[0])) {
      return optionalString(value[0]);
    }
  }
  return undefined;
}

function buildMonitorMutationBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    ...compactObject({
      type: optionalString(input.type),
      name: optionalString(input.name),
      schedules: Array.isArray(input.schedules) ? input.schedules : undefined,
      timezone: optionalString(input.timezone),
      assertions: Array.isArray(input.assertions) ? input.assertions : undefined,
      notify: Array.isArray(input.notify) ? input.notify : optionalRecord(input.notify),
      note: typeof input.note === "string" ? input.note : undefined,
      platform: optionalString(input.platform),
      group: optionalString(input.group),
      request: optionalRecord(input.request),
      grace_seconds: typeof input.grace_seconds === "number" ? input.grace_seconds : undefined,
      failure_tolerance: typeof input.failure_tolerance === "number" ? input.failure_tolerance : undefined,
    }),
    key: requiredString(input.key, "key", providerInputError),
  };
}

function readMonitorsPayload(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  const record = requiredResponseRecord(payload, "Cronitor monitors response");
  if (!Array.isArray(record.monitors)) {
    throw new ProviderRequestError(502, "Cronitor monitors response is missing monitors");
  }
  return record.monitors;
}
