import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { OAuthProviderContext, ProviderActionHandlers } from "../provider-executors.ts";
import type { SharePointCollection } from "./graph-paths.ts";

import {
  base64Bytes,
  compactObject,
  looseArray,
  optionalBoolean,
  optionalInteger,
  optionalObjectArray,
  optionalRawString,
  optionalRecord,
  optionalString,
  optionalStringArray,
  optionalStringOrNull,
  requiredArray,
} from "../../core/cast.ts";
import { encodePathSegment, storeResponseInTransit } from "../../core/request.ts";
import { microsoftGraphJson, microsoftGraphRequest } from "../outlook/microsoft-graph.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { readTransitFileInput } from "../provider-files.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerResponseError,
  readProviderErrorBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";
import {
  childPath,
  driveItemPath,
  graphSegment,
  isCollectionPath,
  sharedItemPath,
  sitePath,
  sitePathFromUrl,
} from "./graph-paths.ts";

const service = "sharepoint";
const label = "SharePoint";
// Graph requires every chunk but the last to be a multiple of 320 KiB and below 60 MiB.
const uploadChunkBytes = 32 * 320 * 1024;
const uploadChunkTimeoutMs = 300_000;
const defaultSearchSize = 25;
const defaultTableRows = 100;

type ActionInput = Record<string, unknown>;
type SharePointActionHandler = (input: ActionInput, context: OAuthProviderContext) => Promise<unknown>;

interface GraphRequest {
  method?: string;
  query?: Record<string, string | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
}

const handlers: ProviderActionHandlers<"sharepoint", SharePointActionHandler> = {
  get_current_user(_input, context) {
    return currentUser(context);
  },
  async search_sites(input, context) {
    const query = { search: requiredInputString(input.query, "query") };
    const { entries, nextLink } = await listPage("sites", "sites", input, context, { query });
    return { sites: entries, nextLink };
  },
  get_site(input, context) {
    const siteUrl = optionalString(input.siteUrl);
    const path = siteUrl ? sitePathFromUrl(siteUrl) : sitePath(requiredInputString(input.siteId, "siteId"));
    return graphRecord(path, context);
  },
  async list_followed_sites(input, context) {
    const { entries, nextLink } = await listPage("followedSites", "me/followedSites", input, context);
    return { sites: entries, nextLink };
  },
  async list_document_libraries(input, context) {
    const { entries, nextLink } = await listPage("libraries", `${siteFrom(input)}/drives`, input, context);
    return { libraries: entries, nextLink };
  },
  async list_folder_children(input, context) {
    const { entries, nextLink } = await listPage("children", `${folderFrom(input)}/children`, input, context);
    return { items: entries, nextLink };
  },
  get_item(input, context) {
    const sharingUrl = optionalString(input.sharingUrl);
    if (sharingUrl) {
      // Resolves a link the user could open in the browser without granting lasting access to the item.
      return graphRecord(sharedItemPath(sharingUrl), context, {
        headers: { prefer: "redeemSharingLinkIfNecessary" },
      });
    }
    return graphRecord(itemFrom(input), context);
  },
  search_files(input, context) {
    return optionalString(input.driveId) ? searchLibrary(input, context) : searchEverywhere(input, context);
  },
  download_file: downloadFile,
  upload_file: uploadFile,
  replace_file: replaceFile,
  create_folder(input, context) {
    const parent = driveItemPath(requiredInputString(input.driveId, "driveId"), {
      id: input.parentItemId,
      idField: "parentItemId",
      path: input.parentPath,
      pathField: "parentPath",
    });
    return graphRecord(`${parent}/children`, context, {
      body: {
        "name": requiredInputString(input.name, "name"),
        "folder": {},
        "@microsoft.graph.conflictBehavior": conflictBehavior(input),
      },
    });
  },
  create_sharing_link(input, context) {
    // Without a scope Graph falls back to the organization's default link, which can be a public one.
    return graphRecord(`${itemFrom(input)}/createLink`, context, {
      body: compactObject({
        type: requiredInputString(input.type, "type"),
        scope: requiredInputString(input.scope, "scope"),
        expirationDateTime: optionalString(input.expirationDateTime),
      }),
    });
  },
  async list_lists(input, context) {
    const { entries, nextLink } = await listPage("lists", `${siteFrom(input)}/lists`, input, context);
    return { lists: entries, nextLink };
  },
  create_list(input, context) {
    const columns = optionalObjectArray(input.columns, "columns", providerInputError).map(columnDefinition);
    return graphRecord(`${siteFrom(input)}/lists`, context, {
      body: compactObject({
        displayName: requiredInputString(input.displayName, "displayName"),
        description: optionalString(input.description),
        columns: columns.length > 0 ? columns : undefined,
        list: { template: optionalString(input.template) ?? "genericList" },
      }),
    });
  },
  async list_list_columns(input, context) {
    const { entries, nextLink } = await listPage("columns", `${listFrom(input)}/columns`, input, context);
    return { columns: entries, nextLink };
  },
  async list_list_items(input, context) {
    const { entries, nextLink } = await listPage("items", `${listFrom(input)}/items`, input, context, {
      query: { expand: fieldsExpansion(input), $filter: optionalString(input.filter) },
      headers: optionalBoolean(input.allowUnindexedFilter)
        ? { prefer: "HonorNonIndexedQueriesWarningMayFailRandomly" }
        : undefined,
    });
    return { items: entries, nextLink };
  },
  get_list_item(input, context) {
    return graphRecord(listItemFrom(input), context, { query: { expand: fieldsExpansion(input) } });
  },
  create_list_item(input, context) {
    return graphRecord(`${listFrom(input)}/items`, context, { body: { fields: input.fields } });
  },
  async update_list_item(input, context) {
    const ifMatch = optionalString(input.ifMatch);
    const fields = await graphRecord(`${listItemFrom(input)}/fields`, context, {
      method: "PATCH",
      headers: ifMatch ? { "if-match": ifMatch } : undefined,
      body: input.fields,
    });
    return { itemId: requiredInputString(input.itemId, "itemId"), fields };
  },
  async list_workbook_worksheets(input, context) {
    const payload = await graphRecord(`${itemFrom(input)}/workbook/worksheets`, context);
    return { worksheets: collectionEntries(payload) };
  },
  async list_workbook_tables(input, context) {
    const payload = await graphRecord(`${itemFrom(input)}/workbook/tables`, context);
    return { tables: collectionEntries(payload) };
  },
  async list_table_rows(input, context) {
    const table = graphSegment(requiredInputString(input.table, "table"), "table");
    const top = optionalInteger(input.top) ?? defaultTableRows;
    const skip = optionalInteger(input.skip) ?? 0;
    const payload = await graphRecord(`${itemFrom(input)}/workbook/tables/${table}/rows`, context, {
      query: { $top: String(top), $skip: String(skip) },
    });
    const rows = collectionEntries(payload);
    return { rows, nextSkip: rows.length < top ? null : skip + rows.length };
  },
  get_worksheet_used_range(input, context) {
    const worksheet = graphSegment(requiredInputString(input.worksheet, "worksheet"), "worksheet");
    const valuesOnly = optionalBoolean(input.valuesOnly) ?? true;
    return graphRecord(
      `${itemFrom(input)}/workbook/worksheets/${worksheet}/usedRange(valuesOnly=${valuesOnly})`,
      context,
    );
  },
  update_range(input, context) {
    const worksheet = graphSegment(requiredInputString(input.worksheet, "worksheet"), "worksheet");
    const address = requiredInputString(input.address, "address");
    const values = input.values === undefined ? undefined : rangeCells(input.values, "values", address);
    const formulas = input.formulas === undefined ? undefined : rangeCells(input.formulas, "formulas", address);
    // Without a workbook session Graph saves the change to the file right away.
    return graphRecord(`${itemFrom(input)}/workbook/worksheets/${worksheet}/range(address='${address}')`, context, {
      method: "PATCH",
      body: compactObject({ values, formulas }),
    });
  },
  add_table_rows(input, context) {
    const table = graphSegment(requiredInputString(input.table, "table"), "table");
    return graphRecord(`${itemFrom(input)}/workbook/tables/${table}/rows`, context, {
      body: { values: cellRows(input.rows, "rows") },
    });
  },
};

// Downloads redirect to and uploads target storage hosts chosen by Microsoft, so DNS validation stays on.
export const executors: ProviderExecutors = defineOAuthProviderExecutors(service, handlers);

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: "https://graph.microsoft.com/v1.0",
  auth: { type: "oauth_bearer" },
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher, signal }) {
    const user = await currentUser({ accessToken: input.accessToken, fetcher, signal });
    return {
      profile: { accountId: user.id, displayName: user.mail ?? user.userPrincipalName ?? user.displayName ?? user.id },
      metadata: { currentAccount: user },
    };
  },
};

async function currentUser(context: OAuthProviderContext) {
  const user = await graphRecord("me", context, { query: { $select: "id,displayName,mail,userPrincipalName" } });
  return {
    id: requiredResponseString(user.id, `${label} user id`),
    displayName: optionalStringOrNull(user.displayName),
    mail: optionalStringOrNull(user.mail),
    userPrincipalName: optionalStringOrNull(user.userPrincipalName),
  };
}

async function graphRecord(
  path: string,
  context: OAuthProviderContext,
  request: GraphRequest = {},
): Promise<Record<string, unknown>> {
  return requiredResponseRecord(
    await microsoftGraphJson(path, { ...request, ...graphContext(context) }),
    `${label} response`,
  );
}

function graphContext(context: OAuthProviderContext) {
  return { accessToken: context.accessToken, fetcher: context.fetcher, signal: context.signal, label };
}

/** Read the first page of a collection, or the page behind a nextLink of the same kind of collection. */
async function listPage(
  collection: SharePointCollection,
  path: string,
  input: ActionInput,
  context: OAuthProviderContext,
  request: GraphRequest = {},
): Promise<{ entries: Record<string, unknown>[]; nextLink: string | null }> {
  const nextLink = optionalString(input.nextLink);
  const payload = requiredResponseRecord(
    await microsoftGraphJson(nextLink ?? path, {
      ...graphContext(context),
      headers: request.headers,
      // A nextLink already carries the query of the first page.
      query: nextLink ? undefined : { ...request.query, $top: optionalInteger(input.top)?.toString() },
      allowNextLink: (pathname) => isCollectionPath(collection, pathname),
    }),
    `${label} response`,
  );
  return { entries: collectionEntries(payload), nextLink: optionalString(payload["@odata.nextLink"]) ?? null };
}

function collectionEntries(payload: Record<string, unknown>): Record<string, unknown>[] {
  return requiredArray(payload.value, `${label} collection`, providerResponseError).map((entry) =>
    requiredResponseRecord(entry, `${label} collection entry`),
  );
}

async function searchLibrary(input: ActionInput, context: OAuthProviderContext) {
  if (input.offset !== undefined) {
    throw providerInputError("offset only applies without driveId. Use nextLink instead");
  }
  const driveId = graphSegment(requiredInputString(input.driveId, "driveId"), "driveId");
  // OData escapes a quote inside a string argument by doubling it.
  const query = encodePathSegment(requiredInputString(input.query, "query").replaceAll("'", "''"));
  const path = `drives/${driveId}/root/search(q='${query}')`;
  const { entries, nextLink } = await listPage("search", path, input, context);
  return { items: entries, nextLink, nextOffset: null };
}

async function searchEverywhere(input: ActionInput, context: OAuthProviderContext) {
  if (input.nextLink !== undefined) {
    throw providerInputError("nextLink only applies with driveId. Use offset instead");
  }
  const from = optionalInteger(input.offset) ?? 0;
  const size = optionalInteger(input.top) ?? defaultSearchSize;
  const payload = await graphRecord("search/query", context, {
    body: {
      requests: [
        {
          entityTypes: ["driveItem"],
          query: { queryString: requiredInputString(input.query, "query") },
          from,
          size,
        },
      ],
    },
  });
  const container = optionalRecord(looseArray(collectionEntries(payload)[0]?.hitsContainers)[0]);
  const items = looseArray(container?.hits).map((value) => {
    const hit = requiredResponseRecord(value, `${label} search hit`);
    const resource = requiredResponseRecord(hit.resource, `${label} search hit resource`);
    return {
      ...resource,
      id: requiredResponseString(resource.id ?? hit.hitId, `${label} search hit id`),
      summary: optionalString(hit.summary),
    };
  });
  const hasMore = optionalBoolean(container?.moreResultsAvailable) === true && items.length > 0;
  return { items, nextLink: null, nextOffset: hasMore ? from + items.length : null };
}

async function downloadFile(input: ActionInput, context: OAuthProviderContext) {
  const store = context.transitFiles;
  if (!store) {
    throw providerInputError("SharePoint downloads require transit file storage");
  }
  const path = itemFrom(input);
  const metadata = await graphRecord(path, context, { query: { $select: "id,name,size,file" } });
  const fileFacet = optionalRecord(metadata.file);
  if (!fileFacet) {
    throw providerInputError("Only files can be downloaded, not folders");
  }
  const toPdf = optionalString(input.format) === "pdf";
  const size = optionalInteger(metadata.size);
  if (!toPdf && size !== undefined && size > store.maxBytes) {
    throw new ProviderRequestError(413, `${label} download exceeds ${store.maxBytes} bytes`);
  }

  const response = await microsoftGraphRequest(`${path}/content`, {
    ...graphContext(context),
    query: { format: toPdf ? "pdf" : undefined },
  });
  const originalName = requiredResponseString(metadata.name, `${label} file name`);
  const name = toPdf ? `${originalName.replace(/\.[^.]+$/, "")}.pdf` : originalName;
  const mimeType = toPdf ? "application/pdf" : (optionalString(fileFacet.mimeType) ?? "application/octet-stream");
  const file = await storeResponseInTransit(response, store, {
    name,
    mimeType,
    fieldName: `${label} download`,
    createError: (message) => new ProviderRequestError(413, message),
    signal: context.signal,
  });
  return {
    fileId: requiredResponseString(metadata.id, `${label} file id`),
    name,
    mimeType,
    sizeBytes: file.sizeBytes,
    file,
  };
}

async function uploadFile(input: ActionInput, context: OAuthProviderContext) {
  const { content, sourceName } = await readUploadContent(input, context);
  const name = requiredInputString(optionalString(input.name) ?? sourceName, "name");
  const parent = folderFrom(input);
  const behavior = conflictBehavior(input);
  if (content.size === 0) {
    // An upload session needs at least one byte.
    return graphRecord(`${parent}/children`, context, {
      body: { name, "file": {}, "@microsoft.graph.conflictBehavior": behavior },
    });
  }
  const session = await graphRecord(`${childPath(parent, name)}/createUploadSession`, context, {
    body: { item: { "@microsoft.graph.conflictBehavior": behavior, name } },
  });
  return sendUploadChunks(requiredResponseString(session.uploadUrl, `${label} uploadUrl`), content, context);
}

async function replaceFile(input: ActionInput, context: OAuthProviderContext) {
  const { content } = await readUploadContent(input, context);
  if (content.size === 0) {
    throw providerInputError("The new content must not be empty");
  }
  // A session opened by path would create a missing file, so resolve the existing one and address it by ID.
  const current = await graphRecord(itemFrom(input), context, { query: { $select: "id,file" } });
  if (!optionalRecord(current.file)) {
    throw providerInputError("Only files can be replaced, not folders");
  }
  const target = driveItemPath(requiredInputString(input.driveId, "driveId"), {
    id: requiredResponseString(current.id, `${label} file id`),
    idField: "itemId",
    pathField: "itemPath",
  });
  const ifMatch = optionalString(input.ifMatch);
  const session = await graphRecord(`${target}/createUploadSession`, context, {
    headers: ifMatch ? { "if-match": ifMatch } : undefined,
    body: { item: { "@microsoft.graph.conflictBehavior": "replace" } },
  });
  return sendUploadChunks(requiredResponseString(session.uploadUrl, `${label} uploadUrl`), content, context);
}

async function readUploadContent(
  input: ActionInput,
  context: OAuthProviderContext,
): Promise<{ content: Blob; sourceName?: string }> {
  const text = optionalRawString(input.text);
  if (text !== undefined) {
    return { content: new Blob([text]) };
  }
  if (input.contentBase64 !== undefined) {
    return { content: new Blob([base64Bytes(input.contentBase64, "contentBase64", providerInputError)]) };
  }
  const source = await readTransitFileInput(input.file, context);
  return { content: source.file, sourceName: source.name };
}

/** Send the file in order. The upload URL is already authorized, so the access token must not go with it. */
async function sendUploadChunks(
  uploadUrl: string,
  content: Blob,
  context: OAuthProviderContext,
): Promise<Record<string, unknown>> {
  let start = 0;
  while (start < content.size) {
    const end = Math.min(start + uploadChunkBytes, content.size);
    const chunk = await content.slice(start, end).arrayBuffer();
    const { done, payload } = await runProviderRequest(
      { label: `${label} upload`, signal: context.signal, timeoutMs: uploadChunkTimeoutMs },
      async (signal) => {
        const response = await context.fetcher(uploadUrl, {
          method: "PUT",
          headers: {
            "content-length": String(chunk.byteLength),
            "content-range": `bytes ${start}-${end - 1}/${content.size}`,
          },
          body: chunk,
          signal,
        });
        if (!response.ok) {
          const error = optionalRecord(optionalRecord(await readProviderErrorBody(response, label, signal))?.error);
          throw new ProviderRequestError(
            response.status,
            optionalString(error?.message) ?? `${label} upload failed with status ${response.status}`,
            withRetryAfterSeconds(response),
          );
        }
        const body = await readProviderJsonBody(response, {
          emptyBody: {},
          invalidJsonMessage: `${label} upload returned invalid JSON`,
        });
        return { done: response.status !== 202, payload: requiredResponseRecord(body, `${label} upload response`) };
      },
    );
    if (done) {
      return payload;
    }
    const next = Number.parseInt(optionalStringArray(payload.nextExpectedRanges)?.[0] ?? String(end), 10);
    if (!(next > start)) {
      throw providerResponseError(`${label} upload made no progress`);
    }
    start = next;
  }
  throw providerResponseError(`${label} upload ended without a file`);
}

function siteFrom(input: ActionInput): string {
  return sitePath(requiredInputString(input.siteId, "siteId"));
}

function listFrom(input: ActionInput): string {
  return `${siteFrom(input)}/lists/${graphSegment(requiredInputString(input.listId, "listId"), "listId")}`;
}

function listItemFrom(input: ActionInput): string {
  return `${listFrom(input)}/items/${graphSegment(requiredInputString(input.itemId, "itemId"), "itemId")}`;
}

function folderFrom(input: ActionInput): string {
  return driveItemPath(requiredInputString(input.driveId, "driveId"), {
    id: input.folderItemId,
    idField: "folderItemId",
    path: input.folderPath,
    pathField: "folderPath",
  });
}

function itemFrom(input: ActionInput): string {
  if (!optionalString(input.itemId) && !optionalString(input.itemPath)) {
    throw providerInputError("itemId or itemPath is required");
  }
  return driveItemPath(requiredInputString(input.driveId, "driveId"), {
    id: input.itemId,
    idField: "itemId",
    path: input.itemPath,
    pathField: "itemPath",
  });
}

function conflictBehavior(input: ActionInput): string {
  return optionalString(input.conflictBehavior) ?? "fail";
}

/** Build Graph's column definition, where the type is the name of the one facet that is present. */
function columnDefinition(column: Record<string, unknown>): Record<string, unknown> {
  const name = requiredInputString(column.name, "columns.name");
  const type = requiredInputString(column.type, "columns.type");
  const choices = optionalStringArray(column.choices);
  if ((type === "choice") !== (choices !== undefined)) {
    throw providerInputError(`Column ${name}: choices is required for a choice column and refused for other types`);
  }
  return compactObject({
    name,
    displayName: optionalString(column.displayName),
    required: optionalBoolean(column.required),
    [type]: type === "choice" ? { choices } : type === "dateTime" ? { format: "dateTime" } : {},
  });
}

/** Read a two-dimensional cell array whose rows all have the same, non-zero length. */
function cellRows(value: unknown, fieldName: string): unknown[][] {
  const rows = requiredArray(value, fieldName, providerInputError).map((row) =>
    requiredArray(row, `${fieldName} row`, providerInputError),
  );
  const width = rows[0]?.length ?? 0;
  if (width === 0 || rows.some((row) => row.length !== width)) {
    throw providerInputError(`${fieldName} must have at least one cell and the same number of cells in every row`);
  }
  return rows;
}

/** Read cells that match the range exactly, because Graph copies a single cell into every cell of a larger range. */
function rangeCells(value: unknown, fieldName: string, address: string): unknown[][] {
  const cells = cellRows(value, fieldName);
  const corners = /^([a-z]{1,3})([1-9]\d*)(?::([a-z]{1,3})([1-9]\d*))?$/i.exec(address);
  if (!corners) {
    throw providerInputError("address must be a cell or range such as B4 or A2:C10");
  }
  const [, firstColumn = "", firstRow, lastColumn = firstColumn, lastRow = firstRow] = corners;
  const rowCount = Math.abs(Number(lastRow) - Number(firstRow)) + 1;
  const columnCount = Math.abs(columnNumber(lastColumn) - columnNumber(firstColumn)) + 1;
  if (cells.length !== rowCount || cells[0]?.length !== columnCount) {
    throw providerInputError(
      `${fieldName} has ${cells.length} rows of ${cells[0]?.length} cells, but ${address} has ${rowCount} rows of ${columnCount}`,
    );
  }
  return cells;
}

/** Turn column letters into a number. Example: `AA` => 27. */
function columnNumber(letters: string): number {
  return [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
}

function fieldsExpansion(input: ActionInput): string {
  const names = optionalStringArray(input.fields);
  return names?.length ? `fields(select=${names.join(",")})` : "fields";
}
