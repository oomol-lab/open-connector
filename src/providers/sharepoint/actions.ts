import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { sharePointProviderScopes } from "./scopes.ts";

const service = "sharepoint";

type SharePointActionSource = Omit<ActionDefinition, "id" | "service">;

const siteId = s.nonEmptyString(
  "Site ID returned by search_sites or get_site, such as contoso.sharepoint.com,<guid>,<guid>. Use root for the organization's root site.",
);
const driveId = s.nonEmptyString("Document library ID returned as a drive ID by list_document_libraries.");
const itemId = s.nonEmptyString("File or folder ID in the document library.");
const itemPath = (subject: string): JsonSchema =>
  s.nonEmptyString(`Path of ${subject} from the library root, such as /Plans/2026.`);
const listId = s.nonEmptyString("List ID or list title returned by list_lists.");
const listItemId = s.nonEmptyString("List item ID returned by list_list_items.");
const fieldNames = s.array(
  s.string({
    pattern: "^[^\\s(),;$&='\"/\\\\]+$",
    description: "Internal column name, which can differ from the title shown in SharePoint.",
  }),
  { minItems: 1, description: "Internal names of the columns to return. Omit it to return every column." },
);
const fieldValues = (description: string): JsonSchema =>
  s.object(description, {}, { additionalProperties: true, minProperties: 1 });
const top = s.integer({ minimum: 1, maximum: 200, description: "Maximum number of entries to return per page." });
const nextLink = s.url("nextLink returned by the previous call. Repeat the other inputs unchanged.");
const nextLinkOutput = s.nullableString("Link for the next page, or null on the last page.");
const newItemConflict = (subject: string): JsonSchema =>
  s.stringEnum(["fail", "rename"], {
    default: "fail",
    description: `What to do when ${subject} with the same name exists: stop with an error, or save under a new name.`,
  });

const text = (description: string): JsonSchema => s.string({ description });
const facet = (description: string): JsonSchema => s.record(true, { description });

const site = s.looseObject(
  {
    id: s.nonEmptyString("Site ID."),
    name: text("Site name used in its URL."),
    displayName: text("Site title."),
    description: text("Site description."),
    webUrl: text("URL that opens the site."),
    lastModifiedDateTime: text("Last modification time."),
  },
  { description: "SharePoint site." },
);
const drive = s.looseObject(
  {
    id: s.nonEmptyString("Document library ID, used as driveId."),
    name: text("Library name."),
    driveType: text("Drive type; documentLibrary for a SharePoint library."),
    webUrl: text("URL that opens the library."),
  },
  { description: "SharePoint document library." },
);
const driveItem = s.looseObject(
  {
    id: s.nonEmptyString("File or folder ID."),
    name: text("File or folder name."),
    size: s.integer({ description: "Size in bytes." }),
    webUrl: text("URL that opens the item."),
    eTag: text("Version tag that can be passed as ifMatch when replacing a file."),
    lastModifiedDateTime: text("Last modification time."),
    lastModifiedBy: facet("Who changed the item last."),
    parentReference: facet("Location of the item, including its driveId and path."),
    file: facet("Present when the item is a file."),
    folder: facet("Present when the item is a folder."),
  },
  { description: "File or folder in a document library." },
);
const list = s.looseObject(
  {
    id: s.nonEmptyString("List ID."),
    name: text("List name."),
    displayName: text("List title."),
    description: text("List description."),
    webUrl: text("URL that opens the list."),
    list: facet("List settings such as its template."),
  },
  { description: "SharePoint list." },
);
const column = s.looseObject(
  {
    id: text("Column ID."),
    name: s.nonEmptyString("Internal column name, used in fields and filters."),
    displayName: text("Column title shown in SharePoint."),
    readOnly: s.boolean({ description: "Whether the column cannot be written." }),
    required: s.boolean({ description: "Whether a value is required." }),
    indexed: s.boolean({ description: "Whether the column can be filtered reliably." }),
  },
  { description: "SharePoint list column. The type is given by the facet present, such as text, choice or dateTime." },
);
const listItem = s.looseObject(
  {
    id: s.nonEmptyString("List item ID."),
    webUrl: text("URL that opens the item."),
    eTag: text("Version tag that can be passed as ifMatch when updating."),
    lastModifiedDateTime: text("Last modification time."),
    fields: facet("Column values by internal column name."),
  },
  { description: "SharePoint list item." },
);
const newColumn = s.object(
  {
    name: s.string({
      pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
      description: "Internal column name used in fields and filters. Put spaces and other characters in displayName.",
    }),
    displayName: s.nonEmptyString("Column title shown in SharePoint. Defaults to name."),
    type: s.stringEnum(["text", "number", "choice", "dateTime", "boolean", "personOrGroup"], {
      description: "Type of the column values.",
    }),
    choices: s.array(s.nonEmptyString("Choice."), {
      minItems: 1,
      description: "Allowed values. Required for a choice column and refused for other types.",
    }),
    required: s.boolean({ description: "Whether every item needs a value." }),
  },
  { required: ["name", "type"], description: "Column to create." },
);
const permission = s.looseObject(
  {
    id: s.nonEmptyString("Permission ID."),
    roles: s.stringArray("Roles the link grants, such as read or write."),
    link: s.looseObject(
      {
        type: text("Link type."),
        scope: text("Who can use the link."),
        webUrl: text("The sharing link."),
      },
      { description: "Sharing link." },
    ),
    expirationDateTime: text("When the link stops working, when it expires."),
  },
  { description: "Permission that carries the sharing link." },
);
const download = s.requiredObject("A file stored in local transit storage.", {
  fileId: s.nonEmptyString("SharePoint file ID."),
  name: s.nonEmptyString("File name."),
  mimeType: s.nonEmptyString("File MIME type."),
  sizeBytes: s.nonNegativeInteger("File size in bytes."),
  file: s.requiredObject("The stored transit file.", {
    fileId: s.nonEmptyString("Transit file ID."),
    downloadUrl: s.url("URL for downloading the transit file."),
    sizeBytes: s.nonNegativeInteger("Stored size in bytes."),
    name: s.nonEmptyString("Stored file name."),
    mimeType: s.nonEmptyString("Stored MIME type."),
  }),
});
const worksheet = s.nonEmptyString("Worksheet ID or name returned by list_workbook_worksheets.");
const table = s.nonEmptyString("Table ID or name returned by list_workbook_tables.");
const cellRange = (description: string): JsonSchema =>
  s.looseObject(
    {
      address: text("Address of the range."),
      rowCount: s.integer({ description: "Number of rows." }),
      columnCount: s.integer({ description: "Number of columns." }),
      values: s.array(s.array(s.unknown("Cell value.")), { description: "Cell values by row." }),
      formulas: s.array(s.array(s.unknown("Formula, or the value of a cell without one.")), {
        description: "Cell formulas by row.",
      }),
    },
    { description },
  );
const newCells = (description: string): JsonSchema =>
  s.array(
    s.array(
      s.union([{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }], {
        description: "New cell content.",
      }),
      { minItems: 1, description: "Cells of one row." },
    ),
    { minItems: 1, description },
  );

const page = (key: string, entry: JsonSchema, description: string): JsonSchema =>
  s.actionOutput({ [key]: s.array(entry, { description }), nextLink: nextLinkOutput });

const workbook = sharePointProviderScopes.filesReadWrite;
const read = sharePointProviderScopes.sitesReadAll;
const write = sharePointProviderScopes.sitesReadWriteAll;
const manage = sharePointProviderScopes.sitesManageAll;

const actions: SharePointActionSource[] = [
  action("get_current_user", "read", sharePointProviderScopes.userRead, "Get the signed-in Microsoft account.", {
    input: s.actionInput({}),
    output: s.actionOutput({
      id: s.nonEmptyString("User ID."),
      displayName: s.nullableString("Display name."),
      mail: s.nullableString("Email address, or null when the account has none."),
      userPrincipalName: s.nullableString("Sign-in name."),
    }),
  }),
  action("search_sites", "read", read, "Find SharePoint sites by keyword.", {
    input: s.actionInput({ query: s.nonEmptyString("Keywords in the site's title, URL or content."), nextLink }, [
      "query",
    ]),
    output: page("sites", site, "Matching sites the user can open."),
  }),
  action("get_site", "read", read, "Get one SharePoint site by its ID or by a URL copied from the browser.", {
    input: s.requireExactlyOneProperty(
      s.actionInput({
        siteId,
        siteUrl: s.nonEmptyString(
          "URL of the site on sharepoint.com, such as https://contoso.sharepoint.com/sites/marketing. Page and default library paths after the site are ignored.",
        ),
      }),
      ["siteId", "siteUrl"],
    ),
    output: site,
  }),
  action(
    "list_followed_sites",
    "read",
    read,
    "List the SharePoint sites the user follows. Microsoft refuses this for an account whose OneDrive has never been opened.",
    {
      input: s.actionInput({ nextLink }),
      output: page("sites", site, "Followed sites."),
    },
  ),
  action("list_document_libraries", "read", read, "List the document libraries of a SharePoint site.", {
    input: s.actionInput({ siteId, top, nextLink }, ["siteId"]),
    output: page("libraries", drive, "Document libraries."),
  }),
  action("list_folder_children", "read", read, "List the files and folders in a document library folder.", {
    input: s.actionInput(
      {
        driveId,
        folderItemId: s.nonEmptyString("Folder ID. Omit it and folderPath to list the library root."),
        folderPath: itemPath("the folder"),
        top,
        nextLink,
      },
      ["driveId"],
    ),
    output: page("items", driveItem, "Files and folders."),
  }),
  action(
    "get_item",
    "read",
    read,
    "Get a file or folder by library and ID, by library and path, or by a sharepoint.com link to it.",
    {
      input: s.actionInput({
        driveId,
        itemId,
        itemPath: itemPath("the file or folder"),
        sharingUrl: s.nonEmptyString(
          "sharepoint.com link to the file or folder, used instead of the other inputs. Microsoft Graph requires the write permission to resolve links.",
        ),
      }),
      output: driveItem,
    },
  ),
  action(
    "search_files",
    "read",
    read,
    "Search files and folders by name and content, in one document library or across all SharePoint and OneDrive content the user can open.",
    {
      input: s.actionInput(
        {
          query: s.nonEmptyString(
            "Search text. Without driveId it may use Keyword Query Language, such as filetype:docx budget.",
          ),
          driveId: s.nonEmptyString("Document library to search. Omit it to search everything."),
          top,
          offset: s.nonNegativeInteger("nextOffset of the previous call. Only used without driveId."),
          nextLink: s.url("nextLink of the previous call. Only used with driveId."),
        },
        ["query"],
      ),
      output: s.actionOutput({
        items: s.array(driveItem, {
          description: "Matching items. A search without driveId adds a summary with the matching text.",
        }),
        nextLink: s.nullableString("Next page of a search in one library, or null."),
        nextOffset: s.nullableInteger("Next page of a search across everything, or null."),
      }),
    },
  ),
  action(
    "download_file",
    "read",
    read,
    "Download a document library file into local transit storage, optionally converted to PDF.",
    {
      input: s.actionInput(
        {
          driveId,
          itemId,
          itemPath: itemPath("the file"),
          format: s.stringEnum(["pdf"], { description: "Convert an Office or similar document to PDF." }),
        },
        ["driveId"],
      ),
      output: download,
    },
  ),
  action("upload_file", "write", write, "Upload a new file to a document library. It never replaces a file.", {
    input: s.requireExactlyOneProperty(
      s.actionInput(
        {
          driveId,
          folderItemId: s.nonEmptyString("Destination folder ID. Omit it and folderPath to use the library root."),
          folderPath: itemPath("the destination folder"),
          name: s.nonEmptyString(
            "File name. Defaults to the name of the transit file; required with text or contentBase64.",
          ),
          file: s.transitFile("File uploaded through POST /api/files."),
          contentBase64: s.nonEmptyString("Base64-encoded content for a small file."),
          text: s.string({ description: "Plain-text content for a small text file." }),
          conflictBehavior: newItemConflict("a file"),
        },
        ["driveId"],
      ),
      ["file", "contentBase64", "text"],
    ),
    output: driveItem,
  }),
  action(
    "replace_file",
    "write",
    write,
    "Overwrite an existing document library file with new content. The file keeps its ID and name. The earlier content can only be restored when the library keeps version history. Fails when the file does not exist.",
    {
      input: s.requireExactlyOneProperty(
        s.actionInput(
          {
            driveId,
            itemId,
            itemPath: itemPath("the file"),
            file: s.transitFile("New content uploaded through POST /api/files. Its name is ignored."),
            contentBase64: s.nonEmptyString("New Base64-encoded content for a small file."),
            text: s.nonEmptyString("New plain-text content."),
            ifMatch: s.nonEmptyString(
              "File eTag checked when the upload session starts. It does not protect against changes during upload.",
            ),
          },
          ["driveId"],
        ),
        ["file", "contentBase64", "text"],
      ),
      output: driveItem,
    },
  ),
  action("create_folder", "write", write, "Create a folder in a document library.", {
    input: s.actionInput(
      {
        driveId,
        name: s.nonEmptyString("Folder name."),
        parentItemId: s.nonEmptyString("Parent folder ID. Omit it and parentPath to use the library root."),
        parentPath: itemPath("the parent folder"),
        conflictBehavior: newItemConflict("a folder"),
      },
      ["driveId", "name"],
    ),
    output: driveItem,
  }),
  action(
    "create_sharing_link",
    "write",
    write,
    "Create or reuse a sharing link for a file or folder. For scope=users, grant access to recipients separately.",
    {
      input: s.actionInput(
        {
          driveId,
          itemId,
          type: s.stringEnum(["view", "edit"], {
            description: "Whether people with the link can only read or also edit.",
          }),
          scope: s.stringEnum(["organization", "users", "anonymous"], {
            description:
              "Use organization for signed-in members, users for specific people, or anonymous only when the user requests a public link. This action does not add recipients when scope=users.",
          }),
          expirationDateTime: s.dateTime("When the link stops working."),
        },
        ["driveId", "itemId", "type", "scope"],
      ),
      output: permission,
    },
  ),
  action("list_lists", "read", read, "List the lists of a SharePoint site.", {
    input: s.actionInput({ siteId, top, nextLink }, ["siteId"]),
    output: page("lists", list, "Lists."),
  }),
  action("create_list", "write", manage, "Create a list in a SharePoint site.", {
    input: s.actionInput(
      {
        siteId,
        displayName: s.nonEmptyString("List title."),
        description: s.nonEmptyString("List description."),
        template: s.nonEmptyString(
          "SharePoint list template, such as genericList, documentLibrary, survey, announcements or contacts. Defaults to genericList, which already has a Title column.",
        ),
        columns: s.array(newColumn, { minItems: 1, description: "Columns to add to those of the template." }),
      },
      ["siteId", "displayName"],
    ),
    output: list,
  }),
  action(
    "list_list_columns",
    "read",
    read,
    "List the columns of a SharePoint list with their internal names and types.",
    {
      input: s.actionInput({ siteId, listId, nextLink }, ["siteId", "listId"]),
      output: page("columns", column, "Columns."),
    },
  ),
  action("list_list_items", "read", read, "List or filter the items of a SharePoint list with their column values.", {
    input: s.actionInput(
      {
        siteId,
        listId,
        fields: fieldNames,
        filter: s.nonEmptyString(
          "OData filter on column values, such as fields/Status eq 'Open'. Supports eq, ne, lt, gt, le, ge and startswith.",
        ),
        allowUnindexedFilter: s.boolean({
          description: "Allow filtering by a column that is not indexed. SharePoint may refuse this on large lists.",
        }),
        top,
        nextLink,
      },
      ["siteId", "listId"],
    ),
    output: page("items", listItem, "List items."),
  }),
  action("get_list_item", "read", read, "Get one SharePoint list item with its column values.", {
    input: s.actionInput({ siteId, listId, itemId: listItemId, fields: fieldNames }, ["siteId", "listId", "itemId"]),
    output: listItem,
  }),
  action("create_list_item", "write", write, "Add an item to a SharePoint list.", {
    input: s.actionInput(
      { siteId, listId, fields: fieldValues("Column values by internal column name, such as Title.") },
      ["siteId", "listId", "fields"],
    ),
    output: listItem,
  }),
  action(
    "update_list_item",
    "write",
    write,
    "Change column values of a SharePoint list item. Other columns are kept.",
    {
      input: s.actionInput(
        {
          siteId,
          listId,
          itemId: listItemId,
          fields: fieldValues("Column values to change, by internal column name."),
          ifMatch: s.nonEmptyString("eTag of the item as last read. The update fails if the item changed since."),
        },
        ["siteId", "listId", "itemId", "fields"],
      ),
      output: s.actionOutput({ itemId: listItemId, fields: facet("Column values after the update.") }),
    },
  ),
  action(
    "list_workbook_worksheets",
    "read",
    workbook,
    "List the worksheets of an Excel workbook in a document library.",
    {
      input: s.actionInput({ driveId, itemId }, ["driveId", "itemId"]),
      output: s.actionOutput({
        worksheets: s.array(
          s.looseObject(
            {
              id: s.nonEmptyString("Worksheet ID."),
              name: text("Worksheet name."),
              visibility: text("Visible, Hidden or VeryHidden."),
            },
            { description: "Worksheet." },
          ),
          { description: "Worksheets in workbook order." },
        ),
      }),
    },
  ),
  action(
    "list_workbook_tables",
    "read",
    sharePointProviderScopes.filesRead,
    "List the tables of an Excel workbook in a document library.",
    {
      input: s.actionInput({ driveId, itemId }, ["driveId", "itemId"]),
      output: s.actionOutput({
        tables: s.array(
          s.looseObject(
            { id: s.nonEmptyString("Table ID."), name: text("Table name.") },
            { description: "Workbook table." },
          ),
          { description: "Tables." },
        ),
      }),
    },
  ),
  action("list_table_rows", "read", workbook, "Read the rows of an Excel table in a document library workbook.", {
    input: s.actionInput(
      {
        driveId,
        itemId,
        table,
        top: s.integer({ minimum: 1, maximum: 1000, default: 100, description: "Number of rows to read." }),
        skip: s.nonNegativeInteger("Number of rows to skip."),
      },
      ["driveId", "itemId", "table"],
    ),
    output: s.actionOutput({
      rows: s.array(
        s.looseObject(
          {
            index: s.integer({ description: "Row index in the table." }),
            values: s.array(s.array(s.unknown("Cell value.")), { description: "Cell values of the row." }),
          },
          { description: "Table row." },
        ),
        { description: "Rows, without the header." },
      ),
      nextSkip: s.nullableInteger("skip value for the next call, or null when there are no more rows."),
    }),
  }),
  action(
    "get_worksheet_used_range",
    "read",
    workbook,
    "Read the used cell range of an Excel worksheet in a document library workbook.",
    {
      input: s.actionInput(
        {
          driveId,
          itemId,
          worksheet,
          valuesOnly: s.boolean({ description: "Ignore cells that only have formatting. Defaults to true." }),
        },
        ["driveId", "itemId", "worksheet"],
      ),
      output: cellRange("Used range of the worksheet."),
    },
  ),
  action(
    "update_range",
    "write",
    workbook,
    "Overwrite cells of an Excel worksheet in a document library workbook with values or formulas. Read the cells with get_worksheet_used_range first: the change is saved at once and there is no check for edits made since. Cells outside the range keep their content, but formulas that depend on the changed cells recalculate. The answer holds the new cells; a separate read can show the old ones for a few seconds. Fails when someone else has locked the workbook; do not repeat the call until they have released it.",
    {
      input: s.requireAnyProperty(
        s.actionInput(
          {
            driveId,
            itemId,
            worksheet,
            address: s.string({
              pattern: "^[A-Za-z]{1,3}[1-9][0-9]*(:[A-Za-z]{1,3}[1-9][0-9]*)?$",
              description: "Cell or range in A1 style without the worksheet name, such as B4 or A2:C10.",
            }),
            values: newCells(
              'New values by row, with exactly the rows and columns of address, such as [[1200]] for B4. null leaves a cell unchanged and "" clears it. Send numbers as numbers and dates as YYYY-MM-DD. Excel may read text that starts with =, + or - as a formula; put an apostrophe in front to keep it as text.',
            ),
            formulas: newCells(
              'New formulas by row in English A1 notation, such as [["=SUM(B2:B3)"]], with exactly the rows and columns of address. null leaves a cell unchanged. When values is sent too, use null here for every cell that values sets, and the other way round.',
            ),
          },
          ["driveId", "itemId", "worksheet", "address"],
        ),
        ["values", "formulas"],
      ),
      output: cellRange("The range after the update."),
    },
  ),
  action(
    "add_table_rows",
    "write",
    workbook,
    "Add rows to the end of an Excel table in a document library workbook. Existing rows are kept. Read the table's header with get_worksheet_used_range first to learn the column order. Send all rows in one call. After a timeout, read the table before repeating the call, because the rows may have been added. A read can miss new rows for a few seconds. Fails when someone else has locked the workbook; do not repeat the call until they have released it. For cells that are not in a table, use update_range on the first empty row.",
    {
      input: s.actionInput(
        {
          driveId,
          itemId,
          table,
          rows: newCells(
            "Rows to add, each with one value for every table column in table order. null sets nothing in that cell. Send numbers as numbers and dates as YYYY-MM-DD. Excel may read text that starts with =, + or - as a formula; put an apostrophe in front to keep it as text.",
          ),
        },
        ["driveId", "itemId", "table", "rows"],
      ),
      output: s.looseObject(
        {
          index: s.nullableInteger("Row index in the table, when Microsoft Graph returns it."),
          values: s.array(s.array(s.unknown("Cell value.")), { description: "Cell values of the added rows." }),
        },
        { description: "Added table rows." },
      ),
    },
  ),
];

export const sharePointActions: ActionDefinition[] = actions.map((source) => defineProviderAction(service, source));

function action(
  name: string,
  operationType: ActionDefinition["operationType"],
  scope: string,
  description: string,
  schemas: { input: JsonSchema; output: JsonSchema },
): SharePointActionSource {
  return {
    name,
    operationType,
    description,
    requiredScopes: [scope],
    providerPermissions: [scope],
    inputSchema: schemas.input,
    outputSchema: schemas.output,
  };
}
