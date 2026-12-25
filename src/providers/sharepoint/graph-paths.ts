import { Buffer } from "node:buffer";
import { optionalString } from "../../core/cast.ts";
import { encodePathSegment, hasPathTraversalSegment } from "../../core/request.ts";
import { providerInputError } from "../provider-runtime.ts";

/** Paginated endpoints whose `@odata.nextLink` a caller may hand back. */
export type SharePointCollection =
  | "sites"
  | "followedSites"
  | "libraries"
  | "children"
  | "search"
  | "lists"
  | "columns"
  | "items";

const collectionPaths: Record<SharePointCollection, RegExp> = {
  sites: /^sites$/i,
  followedSites: /^(?:me|users\/[^/]+)\/followedSites$/i,
  libraries: /^sites\/[^/]+\/drives$/i,
  children: /^drives\/[^/]+\/(?:root|items\/[^/]+|root:\/.+:)\/children$/i,
  search: /^drives\/[^/]+\/(?:root|items\/[^/]+)\/(?:microsoft\.graph\.)?search\(.*\)$/i,
  lists: /^sites\/[^/]+\/lists$/i,
  columns: /^sites\/[^/]+\/lists\/[^/]+\/columns$/i,
  items: /^sites\/[^/]+\/lists\/[^/]+\/items$/i,
};

// First path segment after a site that belongs to a page, list or default library rather than to a subsite.
const sitePagePattern = /^(?:_.*|.*\.aspx|SitePages|Lists|Forms|Shared Documents|Documents)$/i;

/** Encode one identifier or name as a single Graph path segment. */
export function graphSegment(value: string, fieldName: string): string {
  const encoded = encodePathSegment(value);
  if (value.includes("\\") || hasPathTraversalSegment(encoded)) {
    throw providerInputError(`${fieldName} must not contain ".", "..", or backslash path segments`);
  }
  return encoded;
}

/** Path of a site by ID. The commas of a composite site ID stay readable, as Graph documents them. */
export function sitePath(siteId: string): string {
  return `sites/${graphSegment(siteId, "siteId").replaceAll("%2C", ",")}`;
}

/**
 * Turn a site URL copied from the browser into Graph's hostname and path address.
 * Example: `https://contoso.sharepoint.com/sites/marketing/SitePages/Home.aspx` =>
 * `sites/contoso.sharepoint.com:/sites/marketing`.
 */
export function sitePathFromUrl(siteUrl: string): string {
  const url = parseSharePointUrl(siteUrl, "siteUrl");
  const segments = decodePath(url.pathname, "siteUrl");
  if (segments[0]?.startsWith(":")) {
    throw providerInputError("siteUrl is a link to a file or folder. Use get_item with sharingUrl instead");
  }
  // In /sites/<name> and /teams/<name> the name comes first and can be anything, even "Documents".
  const named = /^(?:sites|teams)$/i.test(segments[0] ?? "") ? 2 : 0;
  const end = segments.findIndex((segment, index) => index >= named && sitePagePattern.test(segment));
  const path = (end === -1 ? segments : segments.slice(0, end)).map((segment) => graphSegment(segment, "siteUrl"));
  return path.length === 0 ? `sites/${url.hostname}` : `sites/${url.hostname}:/${path.join("/")}`;
}

/** Encode a sharing URL as the `u!` token that Graph's shares endpoint takes. */
export function sharedItemPath(sharingUrl: string): string {
  const url = parseSharePointUrl(sharingUrl, "sharingUrl");
  return `shares/u!${Buffer.from(url.href, "utf8").toString("base64url")}/driveItem`;
}

/** Path of a file or folder in a library; neither an ID nor a path means the library root. */
export function driveItemPath(
  driveId: string,
  item: { id?: unknown; idField: string; path?: unknown; pathField: string },
): string {
  const root = `drives/${graphSegment(driveId, "driveId")}/root`;
  const id = optionalString(item.id);
  const path = optionalString(item.path);
  if (id !== undefined && path !== undefined) {
    throw providerInputError(`Use either ${item.idField} or ${item.pathField}, not both`);
  }
  if (id !== undefined) {
    return `drives/${graphSegment(driveId, "driveId")}/items/${graphSegment(id, item.idField)}`;
  }
  const segments = (path ?? "")
    .split("/")
    .filter(Boolean)
    .map((segment) => graphSegment(segment, item.pathField));
  return segments.length === 0 ? root : `${root}:/${segments.join("/")}:`;
}

/** Address a child by name below a path returned by {@link driveItemPath}. */
export function childPath(parentPath: string, name: string): string {
  if (name.includes("/")) {
    throw providerInputError("name must not contain /");
  }
  const child = graphSegment(name, "name");
  return parentPath.endsWith(":") ? `${parentPath.slice(0, -1)}/${child}:` : `${parentPath}:/${child}:`;
}

/** Whether the path of a caller-supplied nextLink belongs to the collection being paged. */
export function isCollectionPath(collection: SharePointCollection, pathname: string): boolean {
  if (hasPathTraversalSegment(pathname)) {
    return false;
  }
  const segments = pathname
    .replace(/^\/v1\.0\//, "")
    .split("/")
    .map((segment) => decodeURIComponent(segment));
  if (segments.some((segment) => segment.includes("/") && !/search\(/i.test(segment))) {
    return false;
  }
  // Graph may return either `drives/id` or the OData key form `drives('id')`.
  const path = segments.map((segment) => segment.replace(/^(\w+)\('([^']+)'\)$/, "$1/$2")).join("/");
  return collectionPaths[collection].test(path);
}

// The URL is only taken apart here. No request is ever sent to it.
function parseSharePointUrl(value: string, fieldName: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw providerInputError(`${fieldName} must be a valid URL`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    !/^[a-z\d-]+\.sharepoint\.com$/.test(url.hostname)
  ) {
    throw providerInputError(`${fieldName} must be an https://<tenant>.sharepoint.com URL`);
  }
  return url;
}

function decodePath(pathname: string, fieldName: string): string[] {
  try {
    return pathname
      .split("/")
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    throw providerInputError(`${fieldName} must be a valid URL`);
  }
}
