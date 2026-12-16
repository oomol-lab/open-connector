import type { CredentialValidationResult, TransitFileWriter } from "../../core/types.ts";
import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import { XMLParser, XMLValidator } from "fast-xml-parser";
import { optionalRawString, optionalRecord, optionalString, requiredRawString } from "../../core/cast.ts";
import { assertPublicHttpUrl, isPrivateNetworkAccessAllowed, readBoundedResponseBytes } from "../../core/request.ts";
import {
  basicAuthorizationHeader,
  createProviderTimeout,
  isAbortLikeError,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderTextBody,
  defaultProviderJsonMaxResponseBytes,
  requiredInputString,
  requiredResponseRecord,
} from "../provider-runtime.ts";

const requestTimeoutMs = 60_000;
const maxMetadataResponseBytes = 5 * 1024 * 1024;
const maxErrorResponseBytes = 64 * 1024;

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  ignoreDeclaration: true,
  parseTagValue: false,
  removeNSPrefix: true,
  trimValues: true,
  isArray: (tagName) => tagName === "response" || tagName === "propstat",
});

interface NextcloudConnection {
  baseUrl: string;
  username: string;
  appPassword: string;
}

export interface NextcloudActionContext extends NextcloudConnection {
  fetcher: ProviderFetch;
  signal?: AbortSignal;
  transitFiles?: TransitFileWriter;
}

type NextcloudRequestPhase = "validate" | "execute";
type NextcloudActionHandler = ProviderRuntimeHandler<NextcloudActionContext>;

interface NextcloudFileEntry {
  path: string;
  name: string;
  type: "file" | "directory" | "unknown";
  href: string;
  fileId: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  uploadedAt: string | null;
  createdAt: string | null;
  lastModified: string | null;
  etag: string | null;
  permissions: string | null;
}

interface DirectoryPage {
  entries: NextcloudFileEntry[];
  nextCursor: string | null;
}

export const nextcloudActionHandlers: Record<string, NextcloudActionHandler> = {
  async get_current_user(_input, context) {
    const user = await getCurrentUser(context, "execute");
    return { user };
  },
  async list_directory(input, context) {
    const path = normalizeRemotePath(optionalRawString(input.path));
    const page = await listDirectory(context, path, readLimit(input.limit), optionalRawString(input.cursor));
    return { path, ...page };
  },
  async get_file_info(input, context) {
    const path = normalizeRemotePath(requiredRawString(input.path, "path", providerInputError));
    const entries = await requestDavEntries(context, path, "0", directoryPropfindBody(), "execute", "PROPFIND", false);
    const entry = entries[0];
    if (!entry) {
      throw new ProviderRequestError(404, `Nextcloud returned no metadata for ${path}`);
    }
    return { entry: { ...entry, path } };
  },
  async search_files(input, context) {
    const query = requiredInputString(input.query, "query");
    const path = normalizeRemotePath(optionalRawString(input.path));
    const entries = await searchFiles(context, query, path, readLimit(input.limit));
    return { query, path, entries };
  },
  async download_file(input, context) {
    const path = normalizeRemotePath(requiredRawString(input.path, "path", providerInputError));
    if (!context.transitFiles?.createFromStream)
      throw new ProviderRequestError(503, "Nextcloud downloads require local streaming storage.");

    const response = await requestNextcloudResponse(
      context,
      "GET",
      buildWebDavUrl(context, path, false),
      { "accept-encoding": "identity" },
      "execute",
    );
    const mimeType = response.headers.get("content-type") ?? "application/octet-stream";
    const name = readFilename(response.headers.get("content-disposition")) ?? basename(path) ?? "download";
    const upload = await context.transitFiles.createFromStream({
      body: response.body ?? new Blob([]).stream(),
      name,
      mimeType,

      signal: context.signal,
    });
    return { file: { name, mimeType, sizeBytes: upload.sizeBytes, downloadUrl: upload.downloadUrl } };
  },
};

export function createNextcloudContext(
  values: Record<string, string>,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
  transitFiles?: TransitFileWriter,
): NextcloudActionContext {
  return {
    baseUrl: normalizeNextcloudBaseUrl(values.baseUrl),
    username: requiredInputString(values.username, "username"),
    appPassword: requiredInputString(values.appPassword, "appPassword"),
    fetcher,
    signal,
    transitFiles,
  };
}

export async function validateNextcloudCredential(
  values: Record<string, string>,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const context = createNextcloudContext(values, fetcher, signal);
  const user = await getCurrentUser(context, "validate");
  const host = new URL(context.baseUrl).host;
  return {
    profile: {
      accountId: `nextcloud:${host}:${user.id}`,
      displayName: `${user.displayName} (${host})`,
    },
    grantedScopes: ["files.read", "user.read"],
    metadata: {
      baseUrl: context.baseUrl,
      username: context.username,
      userId: user.id,
      validationEndpoint: "/ocs/v2.php/cloud/user",
    },
  };
}

export function normalizeNextcloudBaseUrl(
  value: unknown,
  allowPrivateNetwork: boolean = isPrivateNetworkAccessAllowed(),
): string {
  const raw = requiredInputString(value, "baseUrl");
  const url = assertPublicHttpUrl(raw, {
    fieldName: "baseUrl",
    allowPrivateNetwork,
    createError: providerInputError,
  });
  if (url.username || url.password) {
    throw providerInputError("baseUrl must not include credentials");
  }
  if (url.protocol !== "https:" && !allowPrivateNetwork) {
    throw providerInputError("baseUrl must use https");
  }
  url.search = "";
  url.hash = "";
  url.pathname = trimTrailingSlash(url.pathname);
  return url.toString().replace(/\/$/u, "");
}

async function getCurrentUser(
  context: NextcloudActionContext,
  phase: NextcloudRequestPhase,
): Promise<{
  id: string;
  displayName: string;
  email: string | null;
  enabled: boolean | null;
  storageLocation: string | null;
}> {
  const url = new URL("ocs/v2.php/cloud/user", `${context.baseUrl}/`);
  url.searchParams.set("format", "json");
  const payload = await requestNextcloudJson(context, url, phase);
  const ocs = optionalRecord(payload.ocs);
  const data = optionalRecord(ocs?.data);
  if (!data) {
    throw providerResponseError("Nextcloud returned an invalid user response");
  }

  const id = optionalString(data.id) ?? context.username;
  const displayName = optionalString(data.displayname) ?? optionalString(data["display-name"]) ?? id;
  return {
    id,
    displayName,
    email: optionalString(data.email) ?? null,
    enabled: typeof data.enabled === "boolean" ? data.enabled : null,
    storageLocation: optionalString(data.storageLocation) ?? null,
  };
}

async function listDirectory(
  context: NextcloudActionContext,
  path: string,
  limit: number,
  cursor?: string,
): Promise<DirectoryPage> {
  const prefix = path === "/" ? "/" : `${path}/`;
  if (
    cursor !== undefined &&
    (!cursor.startsWith(prefix) || !cursor.slice(prefix.length) || cursor.slice(prefix.length).includes("/"))
  ) {
    throw providerInputError("cursor must belong to the requested directory");
  }
  const entries = await requestDavEntries(context, path, "1", directoryPropfindBody(), "execute");
  // Resume by path rather than position so removals do not shift later entries past the cursor.
  // Entries added before the cursor are discovered on the next directory scan.
  const remaining = entries
    .filter((entry) => entry.path !== path && (cursor === undefined || entry.path > cursor))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const page = remaining.slice(0, limit);
  return {
    entries: page,
    nextCursor: remaining.length > limit ? page[page.length - 1]!.path : null,
  };
}

async function searchFiles(
  context: NextcloudActionContext,
  query: string,
  path: string,
  limit: number,
): Promise<NextcloudFileEntry[]> {
  const body = searchRequestBody(context, query, path, limit);
  const entries = await requestDavEntries(context, path, "infinity", body, "execute", "SEARCH");
  return entries.filter((entry) => entry.path !== path).slice(0, limit);
}

async function requestDavEntries(
  context: NextcloudActionContext,
  path: string,
  depth: "0" | "1" | "infinity",
  body: string | undefined,
  phase: NextcloudRequestPhase,
  method: "PROPFIND" | "SEARCH" = "PROPFIND",
  directory = true,
): Promise<NextcloudFileEntry[]> {
  const response = await requestNextcloudResponse(
    context,
    method,
    method === "SEARCH" ? new URL("remote.php/dav/", `${context.baseUrl}/`) : buildWebDavUrl(context, path, directory),
    {
      "accept": "application/xml, text/xml",
      "content-type": "text/xml; charset=utf-8",
      depth,
    },
    phase,
    body,
  );
  const xml = await readProviderTextBody(
    response,
    "Nextcloud WebDAV",
    defaultProviderJsonMaxResponseBytes,
    context.signal,
  );
  return parseDavEntries(xml, context);
}

async function requestNextcloudJson(
  context: NextcloudActionContext,
  url: URL,
  phase: NextcloudRequestPhase,
): Promise<Record<string, unknown>> {
  const response = await requestNextcloudResponse(context, "GET", url, { accept: "application/json" }, phase);
  const bytes = await readBoundedResponseBytes(response, {
    maxBytes: maxMetadataResponseBytes,
    fieldName: "Nextcloud JSON response",
    createError: (message) => new ProviderRequestError(413, message),
  });
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw providerResponseError("Nextcloud returned invalid JSON");
  }
  const record = optionalRecord(payload);
  const ocs = optionalRecord(record?.ocs);
  const meta = optionalRecord(ocs?.meta);
  const statusCode = readInteger(meta?.statuscode);
  if (statusCode !== null && statusCode >= 400) {
    throw new ProviderRequestError(statusCode, optionalString(meta?.message) ?? "Nextcloud OCS request failed");
  }
  if (!record || !ocs) {
    throw providerResponseError("Nextcloud returned an invalid OCS response");
  }
  return record;
}

async function requestNextcloudResponse(
  context: NextcloudActionContext,
  method: string,
  url: URL,
  additionalHeaders: Record<string, string> = {},
  phase: NextcloudRequestPhase,
  body?: string,
): Promise<Response> {
  const timeout = createProviderTimeout(context.signal, requestTimeoutMs);
  try {
    const response = await context.fetcher(url, {
      method,
      headers: {
        "accept": "application/json",
        "authorization": basicAuthorizationHeader(`${context.username}:${context.appPassword}`),
        "user-agent": providerUserAgent,
        "OCS-APIRequest": "true",
        ...additionalHeaders,
      },
      body,
      signal: timeout.signal,
    });
    if (!response.ok) {
      const message = await readNextcloudErrorMessage(response);
      const status =
        phase === "validate" && (response.status === 401 || response.status === 403) ? 400 : response.status;
      throw new ProviderRequestError(status || 502, message ?? `Nextcloud request failed with HTTP ${response.status}`);
    }
    return response;
  } catch (error) {
    if (error instanceof ProviderRequestError) {
      throw error;
    }
    if (timeout.didTimeout() || isAbortLikeError(error)) {
      throw new ProviderRequestError(504, "Nextcloud request timed out");
    }
    throw new ProviderRequestError(
      502,
      error instanceof Error ? `Nextcloud request failed: ${error.message}` : "Nextcloud request failed",
    );
  } finally {
    timeout.cleanup();
  }
}

async function readNextcloudErrorMessage(response: Response): Promise<string | undefined> {
  const bytes = await readBoundedResponseBytes(response, {
    maxBytes: maxErrorResponseBytes,
    fieldName: "Nextcloud error response",
    createError: (message) => new ProviderRequestError(413, message),
  }).catch(() => new Uint8Array());
  const text = new TextDecoder().decode(bytes).trim();
  if (!text) {
    return undefined;
  }
  try {
    const payload = JSON.parse(text) as unknown;
    const ocs = optionalRecord(optionalRecord(payload)?.ocs);
    return optionalString(optionalRecord(ocs?.meta)?.message) ?? text;
  } catch {
    return text.slice(0, 1000);
  }
}

function hasForbiddenXmlDeclaration(xml: string): boolean {
  let offset = 0;
  while ((offset = xml.indexOf("<", offset)) !== -1) {
    const end = xml.startsWith("<!--", offset)
      ? "-->"
      : xml.startsWith("<![CDATA[", offset)
        ? "]]>"
        : xml.startsWith("<?", offset)
          ? "?>"
          : undefined;
    if (end) {
      const close = xml.indexOf(end, offset + 2);
      if (close < 0) return true;
      offset = close + end.length;
      continue;
    }
    if (xml.startsWith("<!", offset)) return true;
    offset++;
  }
  return false;
}

function parseDavEntries(xml: string, context: NextcloudActionContext): NextcloudFileEntry[] {
  if (hasForbiddenXmlDeclaration(xml)) throw providerResponseError("Unexpected Nextcloud XML declaration");
  const validation = XMLValidator.validate(xml);
  if (validation !== true) {
    throw new ProviderRequestError(502, "Nextcloud returned malformed WebDAV XML", validation.err);
  }

  let parsed: unknown;
  try {
    parsed = xmlParser.parse(xml) as unknown;
  } catch (error) {
    throw new ProviderRequestError(
      502,
      error instanceof Error
        ? `Nextcloud WebDAV XML parsing failed: ${error.message}`
        : "Nextcloud WebDAV XML parsing failed",
    );
  }
  const multistatus = optionalRecord(parsed)?.multistatus;
  if (multistatus === "") return [];
  const responses = asRecords(requiredResponseRecord(multistatus, "Nextcloud WebDAV multistatus").response);
  return responses.flatMap((response) => {
    const href = optionalString(response.href);
    if (!href) {
      return [];
    }
    const prop = readSuccessfulProp(response);
    return [normalizeDavEntry(href, prop, context)];
  });
}

function readSuccessfulProp(response: Record<string, unknown>): Record<string, unknown> {
  const propstats = asRecords(response.propstat);
  const successful =
    propstats.find((propstat) => (optionalString(propstat.status) ?? "").includes(" 200 ")) ?? propstats[0];
  return optionalRecord(successful?.prop) ?? {};
}

function normalizeDavEntry(
  href: string,
  prop: Record<string, unknown>,
  context: NextcloudActionContext,
): NextcloudFileEntry {
  const path = pathFromHref(href, context);
  const name = optionalString(prop.displayname) ?? basename(path) ?? "/";
  const davCreated = optionalString(prop.creationdate);
  const createdMillis = davCreated ? Date.parse(davCreated) : NaN;
  const resourceType = optionalRecord(prop.resourcetype);
  const type = resourceType && Object.prototype.hasOwnProperty.call(resourceType, "collection") ? "directory" : "file";
  return {
    path,
    name,
    type,
    href,
    fileId: optionalString(prop.fileid) ?? null,
    contentType: optionalString(prop.getcontenttype) ?? null,
    sizeBytes: readInteger(prop.getcontentlength),
    uploadedAt: serverDate(prop.upload_time),
    createdAt:
      serverDate(prop.creation_time) ??
      (Number.isFinite(createdMillis) && createdMillis !== 0 ? new Date(createdMillis).toISOString() : null),
    lastModified: optionalString(prop.getlastmodified) ?? null,
    etag: optionalString(prop.getetag) ?? null,
    permissions: optionalString(prop.permissions) ?? null,
  };
}

function pathFromHref(href: string, context: NextcloudActionContext): string {
  // SEARCH can return DAV-relative hrefs, while PROPFIND includes the installation prefix.
  const dav = new URL("remote.php/dav/", `${context.baseUrl}/`);
  const url = new URL(href, dav);
  if (url.origin !== dav.origin) throw providerResponseError("Nextcloud returned an unexpected WebDAV origin");
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw providerResponseError("Nextcloud returned a malformed WebDAV path");
  }
  const files = `/files/${context.username}`;
  const full = `${decodeURIComponent(dav.pathname)}files/${context.username}`;
  for (const root of [full, files]) {
    if (pathname === root || pathname.startsWith(`${root}/`)) {
      return normalizeRemotePath(pathname.slice(root.length));
    }
  }
  throw providerResponseError("Nextcloud returned an entry outside the user's files");
}

function buildWebDavUrl(context: NextcloudActionContext, path: string, directory: boolean): URL {
  const base = new URL(`${context.baseUrl}/`);
  const basePath = trimTrailingSlash(base.pathname);
  const segments = normalizeRemotePath(path)
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment));
  const root = `${basePath === "/" ? "" : basePath}/remote.php/dav/files/${encodeURIComponent(context.username)}`;
  base.pathname = `${root}${segments.length ? `/${segments.join("/")}` : ""}${directory ? "/" : ""}`;
  base.search = "";
  base.hash = "";
  return base;
}

function directoryPropfindBody(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:prop><d:displayname/><d:getlastmodified/><nc:upload_time/><nc:creation_time/><d:creationdate/><d:getcontentlength/><d:getcontenttype/><d:resourcetype/><d:getetag/><oc:permissions/><oc:fileid/></d:prop></d:propfind>`;
}

function searchRequestBody(context: NextcloudActionContext, query: string, path: string, limit: number): string {
  // The scope is relative to the DAV root and is a decoded path, not a request URL.
  const scope = `/files/${context.username}${path === "/" ? "" : path}`;
  const pattern = query.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
  const literal = `%${escapeXml(pattern)}%`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<d:searchrequest xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"><d:basicsearch><d:select><d:prop><d:displayname/><d:getlastmodified/><nc:upload_time/><nc:creation_time/><d:creationdate/><d:getcontentlength/><d:getcontenttype/><d:resourcetype/><d:getetag/><oc:permissions/><oc:fileid/></d:prop></d:select><d:from><d:scope><d:href>${escapeXml(scope)}</d:href><d:depth>infinity</d:depth></d:scope></d:from><d:where><d:like><d:prop><d:displayname/></d:prop><d:literal>${literal}</d:literal></d:like></d:where><d:limit><d:nresults>${limit}</d:nresults></d:limit></d:basicsearch></d:searchrequest>`;
}

function normalizeRemotePath(value: string | undefined): string {
  const raw = value || "/";
  const withLeadingSlash = raw.startsWith("/") ? raw : `/${raw}`;
  if (withLeadingSlash.includes("\\")) {
    throw providerInputError("path must not contain backslashes");
  }
  const segments = withLeadingSlash.split("/").filter(Boolean);
  for (const segment of segments) {
    if (segment === "." || segment === "..") {
      throw providerInputError("path must not contain traversal segments");
    }
  }
  return segments.length ? `/${segments.join("/")}` : "/";
}

function readLimit(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 100;
}

function serverDate(value: unknown): string | null {
  const seconds = readInteger(value);
  return seconds && seconds <= 8640000000000 ? new Date(seconds * 1000).toISOString() : null;
}

function readInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function asRecords(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const record = optionalRecord(item);
      return record ? [record] : [];
    });
  }
  const record = optionalRecord(value);
  return record ? [record] : [];
}

function trimTrailingSlash(value: string): string {
  const trimmed = value.replace(/\/+$/u, "");
  return trimmed || "/";
}

function basename(path: string): string | null {
  if (path === "/") {
    return null;
  }
  return path.split("/").filter(Boolean).pop() ?? null;
}

function readFilename(contentDisposition: string | null): string | null {
  if (!contentDisposition) {
    return null;
  }
  const extended = /filename\*\s*=\s*UTF-8''([^;\s]+)/iu.exec(contentDisposition);
  const quoted = /filename\s*=\s*"([^"]*)"/iu.exec(contentDisposition);
  const bare = /filename\s*=\s*([^;"\s]+)/iu.exec(contentDisposition);
  const candidate = extended?.[1] ?? quoted?.[1] ?? bare?.[1];
  if (!candidate) {
    return null;
  }
  try {
    return sanitizeFilename(extended ? decodeURIComponent(candidate) : candidate);
  } catch {
    return sanitizeFilename(candidate);
  }
}

function sanitizeFilename(value: string): string | null {
  const name = value.split(/[\\/]/u).pop()?.trim() ?? "";
  return name && name !== "." && name !== ".." ? name : null;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
