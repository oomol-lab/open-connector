import type { CastErrorFactory } from "../../core/cast.ts";
import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";
import type { AxiomOperation } from "./operation.ts";

import { looseArray, objectArray, optionalRecord, optionalString, recordOrEmpty } from "../../core/cast.ts";
import {
  createProviderRetryDetails,
  encodeNonDotPathSegment,
  parseProviderJsonBodyText,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorBody,
  readProviderTextBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

export const axiomApiUrl = "https://api.axiom.co";
const defaultEdgeUrl = "https://us-east-1.aws.edge.axiom.co";
export const axiomEdgeUrls: readonly string[] = [defaultEdgeUrl, "https://eu-central-1.aws.edge.axiom.co"];

const queryTimeoutMs = 120_000;

const jsonOptions = { emptyBody: undefined, invalidJsonMessage: "Axiom returned invalid JSON" };

/** Axiom reads these lists as repeated parameters, and every other list as one value with commas. */
const repeatedParameters = new Set(["kind", "label"]);

export interface AxiomContext extends ProviderRequestContext {
  token: string;
  /** Organization that a personal access token works in. An API token belongs to one organization and needs none. */
  orgId?: string;
  /** Edge deployment that the connection names. Otherwise the dataset list tells the region of a dataset. */
  edgeUrl?: string;
}

interface AxiomRequest {
  url: URL;
  method?: string;
  accept?: string;
  body?: unknown;
  timeoutMs?: number;
}

export function createAxiomContext(values: Record<string, string>, request: ProviderRequestContext): AxiomContext {
  const token = requiredInputString(values.apiKey, "apiKey");
  const edgeDomain = optionalString(values.edgeDomain);
  return {
    token,
    orgId: isApiToken(token) ? undefined : optionalString(values.orgId),
    edgeUrl: edgeDomain && readEdgeUrl(edgeDomain, providerInputError),
    fetcher: request.fetcher,
    signal: request.signal,
  };
}

export function isApiToken(token: string): boolean {
  return token.startsWith("xaat-");
}

export async function runAxiomOperation(
  operation: AxiomOperation,
  input: Record<string, unknown>,
  context: AxiomContext,
): Promise<unknown> {
  const parameters = new Map(Object.entries(operation.prepare?.(input) ?? input));
  const take = (name: string): unknown => {
    const value = parameters.get(name);
    parameters.delete(name);
    return value;
  };

  const path = operation.path.replace(/\{(\w+)\}/g, (_match, name: string) =>
    encodeNonDotPathSegment(requiredInputString(take(name), name)),
  );
  const isEdgeRequest = path.startsWith("/v1/");
  const url = new URL(path, isEdgeRequest ? await findEdgeUrl(operation.datasetIn?.(input), context) : axiomApiUrl);
  for (const name of operation.method ? (operation.query ?? []) : [...parameters.keys()]) {
    appendParameter(url.searchParams, name, take(name));
  }

  const text = await fetchAxiom(context, {
    url,
    method: operation.method,
    accept: operation.accept,
    body: operation.body
      ? parameters.get(operation.body)
      : operation.method === "PUT" || parameters.size > 0
        ? Object.fromEntries(parameters)
        : undefined,
    timeoutMs: isEdgeRequest ? queryTimeoutMs : undefined,
  });
  return readOutput(operation, text);
}

export async function validateAxiomCredential(context: AxiomContext): Promise<CredentialValidationResult> {
  const datasetCount = await countDatasets(context);
  return {
    profile: {
      accountId: context.orgId,
      displayName: context.orgId ? `Axiom ${context.orgId}` : "Axiom API Token",
    },
    metadata: { apiBaseUrl: axiomApiUrl, validationEndpoint: "/v2/datasets", datasetCount },
  };
}

/** Prove that Axiom knows the token. The count is absent for a valid API token that may not list datasets. */
async function countDatasets(context: AxiomContext): Promise<number | undefined> {
  try {
    return (await listDatasets(context)).length;
  } catch (error) {
    if (!(error instanceof ProviderRequestError)) throw error;
    if (error.status === 403 && isApiToken(context.token)) return undefined;
    if (error.status === 401 && !isApiToken(context.token) && !context.orgId) {
      throw providerInputError(`${error.message}. A personal access token also needs the Organization ID.`);
    }
    if (error.status < 500 && error.status !== 429) throw providerInputError(error.message);
    throw error;
  }
}

/**
 * Find the edge deployment for a request. Axiom keeps a dataset in one region, and only the edge deployment there can
 * query it or add events to it. A request that names no known dataset goes to the region of the organization's own
 * datasets. It is refused unless they are all in one region, because an API token cannot read which one is the default.
 */
async function findEdgeUrl(datasetSource: string | undefined, context: AxiomContext): Promise<string> {
  if (context.edgeUrl) return context.edgeUrl;
  if (datasetSource === undefined) return defaultEdgeUrl;

  const datasets = await listDatasets(context).catch((error: unknown) => {
    if (!(error instanceof ProviderRequestError) || error.status !== 403) throw error;
    throw new ProviderRequestError(
      403,
      "The token may not list datasets, so the region of the data is unknown. Enter the edge deployment in the Axiom connection.",
      error.details,
    );
  });
  const datasetsByName = new Map(datasets.map((dataset) => [dataset.name, dataset]));
  const name = readNames(datasetSource).find((candidate) => datasetsByName.has(candidate));
  const candidates = name ? [datasetsByName.get(name)] : datasets.filter(({ sharedByOrg }) => !sharedByOrg);
  const [edgeDeploymentUrl, ...otherRegions] = new Set(
    candidates.map((dataset) => optionalString(dataset?.edgeDeploymentUrl) ?? defaultEdgeUrl),
  );
  if (!edgeDeploymentUrl || otherRegions.length > 0) {
    throw providerInputError(
      "The request names no dataset that the token can list, so the region of the data is unknown. Name a dataset, or enter the edge deployment in the Axiom connection.",
    );
  }
  return readEdgeUrl(edgeDeploymentUrl, providerResponseError);
}

/**
 * Read the names in an APL or MPL query in the order in which they appear. A dataset is written as ['web-logs'],
 * `web-logs`, or logs. Comments and texts are skipped, and so is a plain word that the query defines with let. A word
 * keeps its wildcard, as in web*, so that it does not count as the dataset web.
 */
function readNames(query: string): string[] {
  const tokens = query.matchAll(
    /\/\/.*|\[\s*(?:'([^']+)'|"([^"]+)")\s*\]|`([^`]+)`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\blet\s+(\w+)|([\w.*-]+)/g,
  );
  const variables = new Set<string>();
  return Array.from(tokens).flatMap(([, singleQuoted, doubleQuoted, backquoted, variable, word]) => {
    if (variable) variables.add(variable);
    return singleQuoted ?? doubleQuoted ?? backquoted ?? (word && !variables.has(word) ? word : []);
  });
}

async function listDatasets(context: AxiomContext): Promise<Record<string, unknown>[]> {
  const text = await fetchAxiom(context, { url: new URL("/v2/datasets?exclude=labels", axiomApiUrl) });
  return objectArray(parseProviderJsonBodyText(text, jsonOptions) ?? [], "Axiom datasets", providerResponseError);
}

async function fetchAxiom(context: AxiomContext, request: AxiomRequest): Promise<string> {
  return runProviderRequest(
    { signal: context.signal, label: "Axiom", timeoutMs: request.timeoutMs },
    async (signal) => {
      const headers = new Headers({
        "accept": request.accept ?? "application/json",
        "authorization": `Bearer ${context.token}`,
        "user-agent": providerUserAgent,
      });
      if (context.orgId) headers.set("x-axiom-org-id", context.orgId);
      if (request.body !== undefined) headers.set("content-type", "application/json");
      const response = await context.fetcher(request.url, {
        method: request.method,
        headers,
        body: JSON.stringify(request.body),
        signal,
      });
      if (!response.ok) throw await readAxiomError(response, signal);
      return readProviderTextBody(response, "Axiom answer", undefined, signal);
    },
  );
}

export async function readAxiomError(response: Response, signal?: AbortSignal): Promise<ProviderRequestError> {
  const body = await readProviderErrorBody(response, "Axiom", signal);
  const reason = optionalString(optionalRecord(body)?.message) ?? optionalString(body);
  const queryLimitDelay = Number(response.headers.get("x-querylimit-retry-after"));
  return new ProviderRequestError(
    // Axiom answers 430 when an organization has used up its ingest or query limit.
    response.status === 430 ? 429 : response.status,
    reason ?? `Axiom request failed with HTTP ${response.status}`,
    queryLimitDelay ? createProviderRetryDetails(body, queryLimitDelay) : withRetryAfterSeconds(response, body),
  );
}

function readOutput(operation: AxiomOperation, text: string): unknown {
  if (!operation.result) return { deleted: true };
  const answer =
    (operation.parse ? operation.parse(text) : parseProviderJsonBodyText(text, jsonOptions)) ?? operation.empty;
  if (answer === undefined) throw providerResponseError("Axiom returned an empty answer");
  const fields = recordOrEmpty(answer);
  return {
    [operation.result]: answer,
    ...Object.fromEntries((operation.repeats ?? []).map((name) => [name, fields[name]])),
  };
}

function appendParameter(parameters: URLSearchParams, name: string, value: unknown): void {
  if (value === undefined) return;
  if (repeatedParameters.has(name)) {
    for (const item of looseArray(value)) parameters.append(name, String(item));
  } else {
    parameters.set(name, String(value));
  }
}

/** Read the domain or URL of an edge deployment. Only an Axiom host is accepted, because the token is sent there. */
function readEdgeUrl(edgeDeployment: string, createError: CastErrorFactory): string {
  const url = URL.parse(edgeDeployment.includes("://") ? edgeDeployment : `https://${edgeDeployment}`);
  if (url?.protocol !== "https:" || !url.hostname.endsWith(".edge.axiom.co")) {
    throw createError("The edge deployment must be a domain such as eu-central-1.aws.edge.axiom.co.");
  }
  return url.origin;
}
