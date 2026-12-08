import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";

import {
  booleanString,
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalObjectArray,
  optionalRawString,
  optionalRecord,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  recordOrEmpty,
} from "../../core/cast.ts";
import { createCustomCaFetch, normalizeCertificateAuthority } from "../../core/custom-ca-fetch.ts";
import { readGuardedFetchNetworkPolicy } from "../../core/guarded-fetch.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed } from "../../core/request.ts";
import {
  createProviderFetch,
  defaultProviderJsonMaxResponseBytes,
  encodeNonDotPathSegment,
  parseProviderJsonBodyText,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderJsonBody,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
} from "../provider-runtime.ts";
import {
  applicationSummaryFields,
  describeApplication,
  hasMultipleSources,
  summarizeApplication,
  summarizeEvent,
  summarizeResourceDiff,
  summarizeSyncWindows,
  summarizeTreeNode,
} from "./runtime-responses.ts";

export interface ArgocdContext {
  token: string;
  baseUrl: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
}

type ArgocdActionHandler = (input: Record<string, unknown>, context: ArgocdContext) => Promise<unknown>;

type ArgocdRequestPhase = "validate" | "execute";

interface ArgocdRequest {
  path: string;
  method?: "GET" | "POST" | "DELETE";
  query?: Record<string, string | undefined>;
  /** Project filter, which Argo CD reads as a repeated query parameter. */
  projects?: readonly string[];
  body?: Record<string, unknown>;
  phase?: ArgocdRequestPhase;
  timeoutMs?: number;
}

/** A request about one application; `path` is relative to the application. */
interface ArgocdApplicationRequest extends Omit<ArgocdRequest, "path" | "projects" | "phase"> {
  path?: string;
}

const defaultListLimit = 100;
const defaultTailLines = 100;
const maxLogBytes = 4 * 1024 * 1024;
/** A refresh answers once Argo CD has regenerated and compared the manifests, which can outlast the shared budget. */
const refreshTimeoutMs = 60_000;
/** The gRPC status Argo CD reports for every refusal, whatever the reason. */
const permissionDeniedCode = 7;
const notArgocdMessage = "This server did not answer as Argo CD. Check that baseUrl is the URL you open Argo CD at.";

export const argocdActionHandlers: ProviderActionHandlers<"argocd", ArgocdActionHandler> = {
  async list_applications(input, context) {
    const list = await requestArgocdJson(context, {
      path: "/api/v1/applications",
      query: {
        selector: optionalString(input.selector),
        repo: optionalString(input.repo),
        appNamespace: optionalString(input.appNamespace),
        fields: applicationSummaryFields,
      },
      projects: optionalStringArray(input.projects),
    });
    // Argo CD filters by neither status and returns every match in one page.
    const matches = looseArray(list.items)
      .map(recordOrEmpty)
      .map(summarizeApplication)
      .filter(
        (application) =>
          matchesFilter(input.healthStatuses, application.healthStatus) &&
          matchesFilter(input.syncStatuses, application.syncStatus),
      );
    return {
      applications: matches.slice(0, optionalInteger(input.limit) ?? defaultListLimit),
      total: matches.length,
    };
  },
  async get_application(input, context) {
    return { application: describeApplication(await requestApplicationJson(context, input)) };
  },
  async get_resource_tree(input, context) {
    const tree = await requestApplicationJson(context, input, { path: "/resource-tree" });
    return {
      resources: looseArray(tree.nodes)
        .map(recordOrEmpty)
        .map(summarizeTreeNode)
        .filter(
          (node) => matchesFilter(input.kinds, node.kind) && matchesFilter(input.healthStatuses, node.healthStatus),
        ),
    };
  },
  async get_application_diff(input, context) {
    const resource = recordOrEmpty(input.resource);
    const response = await requestApplicationJson(context, input, {
      path: "/managed-resources",
      query: {
        group: optionalString(resource.group),
        kind: optionalString(resource.kind),
        namespace: optionalString(resource.namespace),
        name: optionalString(resource.name),
      },
    });
    const items = looseArray(response.items).map(recordOrEmpty);
    return { resources: items.flatMap((item) => summarizeResourceDiff(item) ?? []), compared: items.length };
  },
  async list_application_events(input, context) {
    const resource = recordOrEmpty(input.resource);
    const list = await requestApplicationJson(context, input, {
      path: "/events",
      query: {
        resourceNamespace: optionalString(resource.namespace),
        resourceName: optionalString(resource.name),
        resourceUID: optionalString(resource.uid),
      },
    });
    return { events: looseArray(list.items).map(recordOrEmpty).map(summarizeEvent) };
  },
  get_application_logs: readApplicationLogs,
  async get_revision_metadata(input, context) {
    const revision = encodeNonDotPathSegment(requiredInputString(input.revision, "revision"));
    const metadata = await requestApplicationJson(context, input, {
      path: `/revisions/${revision}/metadata`,
      query: {
        sourceIndex: optionalInteger(input.sourceIndex)?.toString(),
        versionId: optionalInteger(input.historyId)?.toString(),
      },
    });
    return {
      author: optionalStringOrNull(metadata.author),
      date: optionalStringOrNull(metadata.date),
      message: optionalStringOrNull(metadata.message),
      tags: optionalStringArray(metadata.tags) ?? [],
    };
  },
  async get_sync_windows(input, context) {
    const windows = await requestApplicationJson(context, input, { path: "/syncwindows" });
    return {
      canSync: windows.canSync === true,
      activeWindows: summarizeSyncWindows(windows.activeWindows),
      assignedWindows: summarizeSyncWindows(windows.assignedWindows),
    };
  },
  async list_resource_actions(input, context) {
    const resource = readActionTarget(input);
    const response = await requestApplicationJson(context, input, { path: "/resource/actions", query: resource });
    return {
      actions: looseArray(response.actions)
        .map(recordOrEmpty)
        .map((action) => ({
          name: optionalRawString(action.name) ?? "",
          available: action.disabled !== true,
          parameters: looseArray(action.params).flatMap((param) => optionalString(recordOrEmpty(param).name) ?? []),
        })),
    };
  },
  async refresh_application(input, context) {
    const application = await requestApplicationJson(context, input, {
      query: { refresh: input.hard === true ? "hard" : "normal" },
      timeoutMs: refreshTimeoutMs,
    });
    return { application: describeApplication(application) };
  },
  async sync_application(input, context) {
    const revision = optionalString(input.revision);
    const sourceRevisions = optionalObjectArray(input.sourceRevisions, "sourceRevisions", providerInputError);
    if (revision || sourceRevisions.length > 0) await assertRevisionsFitSources(input, context);
    const application = await requestApplicationJson(context, input, {
      path: "/sync",
      method: "POST",
      body: {
        revision,
        // A zero position makes the server reject a switch to multiple sources after the preflight read.
        sourcePositions: revision
          ? [0]
          : sourceRevisions.length > 0
            ? sourceRevisions.map((source) => source.position)
            : undefined,
        revisions: sourceRevisions.length > 0 ? sourceRevisions.map((source) => source.revision) : undefined,
        resources: input.resources,
        dryRun: optionalBoolean(input.dryRun),
      },
    });
    return { application: summarizeApplication(application) };
  },
  async rollback_application(input, context) {
    const id = optionalInteger(input.historyId);
    if (id === undefined) throw providerInputError("historyId is required.");
    const application = await requestApplicationJson(context, input, {
      path: "/rollback",
      method: "POST",
      body: { id, dryRun: optionalBoolean(input.dryRun) },
    });
    return { application: summarizeApplication(application) };
  },
  async terminate_operation(input, context) {
    await requestApplicationJson(context, input, { path: "/operation", method: "DELETE" });
    return { application: requiredInputString(input.application, "application"), terminationRequested: true };
  },
  async run_resource_action(input, context) {
    const action = requiredInputString(input.action, "action");
    await requestApplicationJson(context, input, {
      path: "/resource/actions/v2",
      method: "POST",
      body: {
        ...readActionTarget(input),
        action,
        resourceActionParameters: Object.entries(recordOrEmpty(input.parameters)).map(([name, value]) => ({
          name,
          value,
        })),
      },
    });
    return { application: requiredInputString(input.application, "application"), action, completed: true };
  },
};

export function createArgocdContext(
  values: Record<string, string>,
  token: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): ArgocdContext {
  const certificateAuthority = normalizeCertificateAuthority(values.caCertificate, "caCertificate");
  return {
    token,
    baseUrl: normalizeArgocdBaseUrl(values.baseUrl),
    // A CA-trusting transport is a fresh base fetch, so the injected fetcher's bound policy is passed on explicitly.
    fetcher: createProviderFetch({
      fetch: certificateAuthority ? createCustomCaFetch(certificateAuthority) : fetcher,
      network: readGuardedFetchNetworkPolicy(fetcher),
      allowPrivateNetwork: isPrivateNetworkAccessAllowed,
    }),
    signal,
  };
}

/**
 * Prove the token works and identify it. Argo CD answers this request with 200
 * whether or not the token is valid, and reports a bad one only by leaving
 * `loggedIn` out.
 */
export async function validateArgocdCredential(
  values: Record<string, string>,
  token: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const context = createArgocdContext(values, token, fetcher, signal);
  const user = await requestArgocdJson(context, { path: "/api/v1/session/userinfo", phase: "validate" });
  const username = optionalString(user.username);
  if (user.loggedIn !== true || !username) {
    throw providerInputError("Argo CD did not accept this token. Check that it is complete and has not expired.");
  }
  const { host, pathname } = new URL(context.baseUrl);
  const server = `${host}${pathname === "/" ? "" : pathname}`;
  return {
    profile: { accountId: `argocd:${server}:${username}`, displayName: `${username} on ${server}` },
    metadata: { baseUrl: context.baseUrl },
  };
}

/**
 * Validate an Argo CD server URL, rejecting embedded credentials and unsafe
 * targets and removing query and hash components. A path is kept because Argo
 * CD can be served under a root path. Plain HTTP would send the token in clear
 * text, so it is accepted only when the deployment allows private networks.
 */
export function normalizeArgocdBaseUrl(
  value: unknown,
  allowPrivateNetwork: boolean = isPrivateNetworkAccessAllowed(),
): string {
  const url = assertPublicHttpUrl(requiredInputString(value, "baseUrl"), {
    fieldName: "baseUrl",
    createError: providerInputError,
    allowPrivateNetwork,
  });
  if (url.protocol !== "https:" && !allowPrivateNetwork) throw providerInputError("baseUrl must use https");
  if (url.username || url.password) throw providerInputError("baseUrl must not include credentials");
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/u, "");
}

/** Parse a failed Argo CD response into the error that actions and the proxy report. */
export async function readArgocdError(
  response: Response,
  phase: ArgocdRequestPhase = "execute",
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const body = parseErrorBody(await readProviderErrorTextBody(response, "Argo CD error response", signal));
  // Only Argo CD's own errors carry a code, so one without it came from something in front of the server.
  if (phase === "validate" && body.code === undefined && response.status === 404) {
    return providerInputError(notArgocdMessage);
  }
  const message = body.message ?? `Argo CD request failed with HTTP ${response.status}`;
  // Triggers see a failed request's details but not its message, so the details repeat it.
  return new ProviderRequestError(mapErrorStatus(response.status, phase), message, {
    error: message,
    grpcCode: body.code,
  });
}

interface ArgocdErrorBody {
  message?: string;
  code?: number;
}

/** Ordinary errors are `{ message, code }`; streamed responses such as logs nest them as `{ error: { message, grpc_code } }`. */
function parseErrorBody(text: string): ArgocdErrorBody {
  let body: Record<string, unknown>;
  try {
    body = recordOrEmpty(JSON.parse(text));
  } catch {
    return {};
  }
  const streamed = recordOrEmpty(body.error);
  return {
    message: optionalString(body.message) ?? optionalString(streamed.message),
    code: optionalInteger(body.code) ?? optionalInteger(streamed.grpc_code),
  };
}

function mapErrorStatus(status: number, phase: ArgocdRequestPhase): number {
  if (status >= 500) return 502;
  return phase === "validate" && (status === 401 || status === 403) ? 400 : status;
}

function sendArgocdRequest<T>(
  context: ArgocdContext,
  request: ArgocdRequest,
  read: (response: Response, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const url = new URL(`${context.baseUrl}${request.path}`);
  setSearchParams(url, request.query ?? {});
  for (const project of request.projects ?? []) url.searchParams.append("projects", project);
  return runProviderRequest(
    { signal: context.signal, label: "Argo CD", timeoutMs: request.timeoutMs },
    async (signal) => {
      const method = request.method ?? "GET";
      const headers: Record<string, string> = {
        "accept": "application/json",
        "authorization": `Bearer ${context.token}`,
        "user-agent": providerUserAgent,
      };
      // Argo CD answers 415 to anything but a GET without exactly this type, including a DELETE that has no body.
      if (method !== "GET") headers["content-type"] = "application/json";
      const response = await context.fetcher(url, {
        method,
        headers,
        body: request.body ? JSON.stringify(request.body) : undefined,
        signal,
      });
      if (!response.ok) throw await readArgocdError(response, request.phase, signal);
      return read(response, signal);
    },
  );
}

function requestArgocdJson(context: ArgocdContext, request: ArgocdRequest): Promise<Record<string, unknown>> {
  return sendArgocdRequest(context, request, async (response) =>
    requiredResponseRecord(
      await readProviderJsonBody(response, {
        emptyBody: {},
        // A sign-in page in front of Argo CD, or the wrong URL, answers 200 with HTML.
        invalidJsonMessage: request.phase === "validate" ? notArgocdMessage : "Argo CD returned invalid JSON",
        invalidJsonStatus: request.phase === "validate" ? 400 : undefined,
      }),
      "Argo CD response",
    ),
  );
}

/** Send a request about one application, turning Argo CD's catch-all refusal into the actual reason. */
async function sendApplicationRequest<T>(
  context: ArgocdContext,
  input: Record<string, unknown>,
  request: ArgocdApplicationRequest,
  read: (context: ArgocdContext, request: ArgocdRequest) => Promise<T>,
): Promise<T> {
  const name = requiredInputString(input.application, "application");
  const applicationPath = `/api/v1/applications/${encodeNonDotPathSegment(name)}`;
  const scope = { appNamespace: optionalString(input.appNamespace), project: optionalString(input.project) };
  // Argo CD reads these from the body of a POST and from the query of anything else.
  const scoped =
    request.method === "POST" ? { body: { ...request.body, ...scope } } : { query: { ...request.query, ...scope } };
  try {
    return await read(context, { ...request, ...scoped, path: `${applicationPath}${request.path ?? ""}` });
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    // Any token that may read the application may read its sync windows, which also tell a deploy freeze apart.
    const syncWindows = { path: `${applicationPath}/syncwindows`, query: scope };
    throw await explainPermissionDenied(
      error,
      name,
      request.path === "/sync",
      request.path === "/syncwindows" ? () => Promise.reject(error) : () => requestArgocdJson(context, syncWindows),
    );
  }
}

function requestApplicationJson(
  context: ArgocdContext,
  input: Record<string, unknown>,
  request: ArgocdApplicationRequest = {},
): Promise<Record<string, unknown>> {
  return sendApplicationRequest(context, input, request, requestArgocdJson);
}

function isPermissionDenied(error: unknown): error is ProviderRequestError {
  return (
    error instanceof ProviderRequestError &&
    error.status === 403 &&
    recordOrEmpty(error.details).grpcCode === permissionDeniedCode
  );
}

/**
 * Argo CD answers 403 alike for a missing application, a deploy freeze and a
 * token without permission. Only the last means the connection needs a better
 * token, so ask for the sync windows to find out which it was.
 */
async function explainPermissionDenied(
  error: ProviderRequestError,
  name: string,
  isSync: boolean,
  readSyncWindows: () => Promise<Record<string, unknown>>,
): Promise<ProviderRequestError> {
  let windows: Record<string, unknown>;
  try {
    windows = await readSyncWindows();
  } catch (probeError) {
    return probeError instanceof ProviderRequestError && (probeError.status === 403 || probeError.status === 404)
      ? new ProviderRequestError(404, `Application "${name}" was not found, or this Argo CD token cannot see it.`)
      : error;
  }
  if (isSync && windows.canSync === false) {
    return new ProviderRequestError(
      error.status,
      `${error.message} Current sync window also blocks syncing; this does not identify the cause of the original failure.`,
      error.details,
    );
  }
  return new ProviderRequestError(
    403,
    `This Argo CD token can see application "${name}" but is not allowed to do this: ${error.message}`,
    error.details,
  );
}

/** Refuse revisions Argo CD would silently ignore, which would deploy something other than what was asked for. */
async function assertRevisionsFitSources(input: Record<string, unknown>, context: ArgocdContext): Promise<void> {
  if (input.revision !== undefined && input.sourceRevisions !== undefined) {
    throw providerInputError("Pass either revision or sourceRevisions, not both.");
  }
  const multiple = hasMultipleSources(await requestApplicationJson(context, input));
  if (multiple && input.revision !== undefined) {
    throw providerInputError("This application has multiple sources. Pass sourceRevisions instead of revision.");
  }
  if (!multiple && input.sourceRevisions !== undefined) {
    throw providerInputError("This application has a single source. Pass revision instead of sourceRevisions.");
  }
}

async function readApplicationLogs(input: Record<string, unknown>, context: ArgocdContext): Promise<unknown> {
  const resource = recordOrEmpty(input.resource);
  const request: ArgocdApplicationRequest = {
    path: "/logs",
    query: {
      group: optionalString(resource.group),
      kind: optionalString(resource.kind),
      namespace: optionalString(resource.namespace),
      resourceName: optionalString(resource.name),
      container: optionalString(input.container),
      tailLines: String(optionalInteger(input.tailLines) ?? defaultTailLines),
      sinceSeconds: optionalInteger(input.sinceSeconds)?.toString(),
      previous: booleanString(input.previous),
      follow: "false",
    },
  };
  const filter = optionalRawString(input.filter)?.toLowerCase();
  // A filter usually returns little of what it reads, so it may search through more than could be returned.
  const maxBytes = filter === undefined ? maxLogBytes : defaultProviderJsonMaxResponseBytes;
  const text = await sendApplicationRequest(context, input, request, (context, request) =>
    sendArgocdRequest(context, request, (response, signal) =>
      readProviderTextBody(response, "Argo CD pod log", maxBytes, signal),
    ),
  );
  // Reading any pod ends with a closing entry even when no line matches, so an empty answer means no pod was found.
  if (!text.trim()) {
    throw new ProviderRequestError(404, "No pods were found. Use get_resource_tree to see what the application runs.");
  }
  const { lines, errors } = parseLogStream(text);
  // Argo CD's own filter reads a leading ! as "not" and also drops the errors, so match the text here instead.
  const matches = lines.filter((line) => filter === undefined || line.content.toLowerCase().includes(filter));
  let matchedBytes = 0;
  for (const line of matches) {
    matchedBytes += Buffer.byteLength(line.content, "utf8");
    if (matchedBytes > maxLogBytes)
      throw new ProviderRequestError(
        413,
        "The matching log lines are too large. Narrow the filter or lower tailLines.",
      );
  }
  return {
    // Argo CD merges the pods' lines as they arrive, so a slow pod's can come late. The sort keeps each pod's own order.
    lines: matches.sort((left, right) => compareLogTimestamps(left.timestamp, right.timestamp)),
    errors,
  };
}

function compareLogTimestamps(left: string | null, right: string | null): number {
  const leftMs = left ? Date.parse(left) : Number.NaN;
  const rightMs = right ? Date.parse(right) : Number.NaN;
  const leftOrder = Number.isFinite(leftMs) ? leftMs : Number.POSITIVE_INFINITY;
  const rightOrder = Number.isFinite(rightMs) ? rightMs : Number.POSITIVE_INFINITY;
  if (leftOrder === rightOrder) return 0;
  return leftOrder < rightOrder ? -1 : 1;
}

interface ArgocdLogLine {
  podName: string;
  timestamp: string | null;
  content: string;
}

/** Parse the newline-delimited log stream. An entry without a pod carries why that pod's log could not be read. */
function parseLogStream(text: string): { lines: ArgocdLogLine[]; errors: string[] } {
  const lines: ArgocdLogLine[] = [];
  const errors: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const message = recordOrEmpty(
      parseProviderJsonBodyText(line, {
        emptyBody: {},
        invalidJsonMessage: "Argo CD returned an invalid log stream",
      }),
    );
    if (message.error !== undefined) {
      throw providerResponseError(optionalString(recordOrEmpty(message.error).message) ?? "Argo CD log stream failed");
    }
    const entry = recordOrEmpty(message.result);
    const podName = optionalString(entry.podName);
    const content = optionalRawString(entry.content) ?? "";
    if (podName) lines.push({ podName, timestamp: optionalStringOrNull(entry.timeStampStr), content });
    else if (entry.last !== true) errors.push(content);
  }
  return { lines, errors };
}

function readActionTarget(input: Record<string, unknown>): Record<string, string | undefined> {
  const resource = optionalRecord(input.resource);
  if (!resource) throw providerInputError("resource is required.");
  return {
    group: optionalString(resource.group),
    version: requiredInputString(resource.version, "resource.version"),
    kind: requiredInputString(resource.kind, "resource.kind"),
    namespace: optionalString(resource.namespace),
    resourceName: requiredInputString(resource.name, "resource.name"),
  };
}

function matchesFilter(accepted: unknown, value: unknown): boolean {
  return !Array.isArray(accepted) || accepted.includes(value);
}
