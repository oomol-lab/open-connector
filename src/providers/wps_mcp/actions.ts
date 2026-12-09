import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const fileTypeSchema = s.stringEnum("The kind of file system entry to include.", ["file", "folder", "shortcut"]);
const orderSchema = s.stringEnum("The result sort direction.", ["asc", "desc"]);
const listFilterTypeSchema = s.object(
  "An optional file system entry type filter.",
  { type: fileTypeSchema },
  { optional: ["type"] },
);
const fileSelectorProperties = {
  file_id: s.nonEmptyString("A WPS file ID used to select the document."),
  link_id: s.nonEmptyString("A WPS share link ID used to select the document."),
  url: s.url("A WPS document URL used to select the document."),
};
const dynamicToolOutputSchema = s.unknown(
  "The WPS tool result. A single JSON object text is decoded; upstream fields are preserved. Other content envelopes remain intact.",
);
const toolAnnotationsSchema = s.looseObject("MCP hints supplied by WPS about a tool's behavior.", {
  title: s.optional(s.string("A human-readable title for the tool.")),
  readOnlyHint: s.optional(s.boolean("Whether the tool is expected not to modify data.")),
  destructiveHint: s.optional(s.boolean("Whether the tool may perform destructive operations.")),
  idempotentHint: s.optional(
    s.boolean("Whether repeated calls with the same arguments are expected to be idempotent."),
  ),
  openWorldHint: s.optional(s.boolean("Whether the tool may interact with entities outside WPS.")),
});
const mcpToolSummarySchema = s.object(
  "A tool currently exposed by the connected WPS MCP account.",
  {
    name: s.nonEmptyString("The exact WPS MCP tool name to pass to call_tool."),
    description: s.string("The current tool description supplied by WPS MCP."),
    annotations: toolAnnotationsSchema,
    inputSchema: s.looseObject("The current JSON Schema for the tool arguments, supplied by WPS MCP."),
    outputSchema: s.looseObject("Optional output JSON Schema supplied by WPS MCP."),
    _meta: s.looseObject("Optional tool metadata supplied by WPS MCP."),
  },
  { optional: ["description", "annotations", "inputSchema", "outputSchema", "_meta"], additionalProperties: true },
);
export const wpsMcpActions: ActionDefinition[] = [
  defineProviderAction("wps_mcp", {
    name: "search_files",
    operationType: "read",
    description:
      "Search WPS cloud documents and folders across drives by file name, content, creator, location, type, or time.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.read_file", "wps_mcp.get_file_info"],
    inputSchema: s.object(
      "Filters and pagination for searching WPS cloud documents.",
      {
        keyword: s.string("The search keyword."),
        type: s.stringEnum("The search dimension.", ["file_name", "content", "all"]),
        file_type: fileTypeSchema,
        drive_ids: s.array("Drive IDs to search.", s.nonEmptyString("A WPS drive ID.")),
        parent_ids: s.array("Folder IDs that constrain the search.", s.nonEmptyString("A WPS folder ID.")),
        file_exts: s.array("File extensions to include without leading dots.", s.nonEmptyString("A file extension.")),
        exclude_file_exts: s.array(
          "File extensions to exclude without leading dots.",
          s.nonEmptyString("A file extension."),
        ),
        file_ext_groups: s.array(
          "WPS file extension groups to include.",
          s.nonEmptyString("A WPS file extension group."),
        ),
        channels: s.array("WPS content channels to include.", s.nonEmptyString("A WPS content channel.")),
        exclude_channels: s.array("WPS content channels to exclude.", s.nonEmptyString("A WPS content channel.")),
        device_ids: s.array("Device IDs associated with included files.", s.nonEmptyString("A WPS device ID.")),
        creator_ids: s.array("WPS user IDs whose files should be included.", s.nonEmptyString("A WPS user ID.")),
        modifier_ids: s.array("WPS user IDs that last modified included files.", s.nonEmptyString("A WPS user ID.")),
        receiver_ids: s.array("WPS user IDs that received included files.", s.nonEmptyString("A WPS user ID.")),
        sharer_ids: s.array("WPS user IDs that shared included files.", s.nonEmptyString("A WPS user ID.")),
        scope: s.array("WPS search scopes such as all or share_by_me.", s.nonEmptyString("A WPS search scope.")),
        filter_user_id: s.number("The WPS creator or sharer filter expected by the MCP tool."),
        search_operator_name: s.boolean("Whether creator and sharer names should participate in the search."),
        start_time: s.number("The minimum creation or modification time expected by WPS."),
        end_time: s.number("The maximum creation or modification time expected by WPS."),
        time_type: s.stringEnum("The timestamp field used by the time range.", ["ctime", "mtime", "otime", "stime"]),
        order_by: s.stringEnum("The field used to sort search results.", ["ctime", "mtime"]),
        order: orderSchema,
        page_size: s.number("The page size from 0 to 500. WPS treats zero as 50.", {
          minimum: 0,
          maximum: 500,
        }),
        page_token: s.string("The pagination token returned by the previous search."),
        with_drive: s.boolean("Whether each result should include drive details."),
        with_link: s.boolean("Whether each result should include share link details."),
        with_permission: s.boolean("Whether each result should include operation permissions."),
        with_total: s.boolean("Whether the response should include the total result count."),
      },
      {
        optional: [
          "keyword",
          "type",
          "file_type",
          "drive_ids",
          "parent_ids",
          "file_exts",
          "exclude_file_exts",
          "file_ext_groups",
          "channels",
          "exclude_channels",
          "device_ids",
          "creator_ids",
          "modifier_ids",
          "receiver_ids",
          "sharer_ids",
          "scope",
          "filter_user_id",
          "search_operator_name",
          "start_time",
          "end_time",
          "time_type",
          "order_by",
          "order",
          "page_size",
          "page_token",
          "with_drive",
          "with_link",
          "with_permission",
          "with_total",
        ],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "list_my_files",
    operationType: "read",
    description:
      "List entries in the root of the connected user's WPS cloud documents with filtering, sorting, and pagination.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.list_files", "wps_mcp.read_file"],
    inputSchema: s.object(
      "Filters and pagination for the WPS cloud document root.",
      {
        filter_exts: s.string("Comma-separated lowercase file extensions to include."),
        filter_type: listFilterTypeSchema,
        order: orderSchema,
        order_by: s.stringEnum("The field used to sort entries.", ["ctime", "mtime", "dtime", "fname", "fsize"]),
        page_size: s.number("The page size from 1 to 500.", { minimum: 1, maximum: 500 }),
        page_token: s.string("The pagination token returned by the previous request."),
        with_ext_attrs: s.boolean("Whether each entry should include extended attributes."),
        with_permission: s.boolean("Whether each entry should include operation permissions."),
      },
      {
        optional: [
          "filter_exts",
          "filter_type",
          "order",
          "order_by",
          "page_size",
          "page_token",
          "with_ext_attrs",
          "with_permission",
        ],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "list_files",
    operationType: "read",
    description: "List entries in a known WPS drive folder with filtering, sorting, and pagination.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.read_file"],
    inputSchema: s.object(
      "The WPS drive folder and optional listing controls.",
      {
        drive_id: s.nonEmptyString("The WPS drive ID. Required for parent_id 0; optional for a specific folder ID."),
        parent_id: s.nonEmptyString(
          "The folder ID. Use 0 only with an explicit drive_id; use list_my_files for the personal cloud root.",
        ),
        filter_exts: s.string("Comma-separated lowercase file extensions to include."),
        filter_type: listFilterTypeSchema,
        order: orderSchema,
        order_by: s.stringEnum("The field used to sort entries.", ["ctime", "mtime", "dtime", "fname", "fsize"]),
        page_size: s.number("The page size from 1 to 500.", { minimum: 1, maximum: 500 }),
        page_token: s.string("The pagination token returned by the previous request."),
        with_ext_attrs: s.boolean("Whether each entry should include extended attributes."),
        with_permission: s.boolean("Whether each entry should include operation permissions."),
      },
      {
        optional: [
          "drive_id",
          "filter_exts",
          "filter_type",
          "order",
          "order_by",
          "page_size",
          "page_token",
          "with_ext_attrs",
          "with_permission",
        ],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "list_latest_items",
    operationType: "read",
    description: "List recently accessed WPS documents with creator and file extension filters.",
    requiredScopes: [],
    inputSchema: s.object(
      "Filters and pagination for recently accessed documents.",
      {
        include_creators: s.string("Comma-separated creator IDs to include."),
        exclude_creators: s.string("Comma-separated creator IDs to exclude."),
        include_exts: s.string("Comma-separated file extensions to include."),
        exclude_exts: s.string("Comma-separated file extensions to exclude."),
        page_size: s.number("The page size from 1 to 500. Defaults to 20.", {
          minimum: 1,
          maximum: 500,
        }),
        page_token: s.string("The pagination token returned by the previous request."),
        with_link: s.boolean("Whether to include share link information."),
        with_permission: s.boolean("Whether to include file operation permissions."),
      },
      {
        optional: [
          "include_creators",
          "exclude_creators",
          "include_exts",
          "exclude_exts",
          "page_size",
          "page_token",
          "with_link",
          "with_permission",
        ],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "get_file_link",
    operationType: "read",
    description: "Get the online access link for a WPS cloud document.",
    requiredScopes: [],
    inputSchema: s.object("At least one selector for the document link.", fileSelectorProperties, {
      anyOf: [{ required: ["file_id"] }, { required: ["link_id"] }, { required: ["url"] }],
      optional: ["file_id", "link_id", "url"],
    }),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "download_file",
    operationType: "read",
    description:
      "Get download information for a binary WPS file such as DOCX, XLSX, PDF, PPTX, or an image. Online OTL, DBT, and KSHEET documents are unsupported; use read_file for their content.",
    requiredScopes: [],
    inputSchema: s.object(
      "A file selector and optional download settings.",
      {
        ...fileSelectorProperties,
        drive_id: s.nonEmptyString("The source drive ID. Optional when a file selector is provided."),
        internal: s.boolean("Whether to request an internal-network download URL."),
        storage_base_domain: s.stringEnum("The storage domain for download URLs.", [
          "wps.cn",
          "kdocs.cn",
          "wps365.com",
        ]),
        with_hash: s.boolean("Whether to include file checksum hashes."),
      },
      {
        anyOf: [{ required: ["file_id"] }, { required: ["link_id"] }, { required: ["url"] }],
        optional: ["file_id", "link_id", "url", "drive_id", "internal", "storage_base_domain", "with_hash"],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "get_file_info",
    operationType: "read",
    description: "Get metadata, drive details, extended attributes, or permissions for a WPS file.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.read_file", "wps_mcp.get_sheets_info"],
    inputSchema: s.object(
      "At least one WPS file selector and optional metadata expansions.",
      {
        ...fileSelectorProperties,
        with_drive: s.boolean("Whether the response should include the containing drive."),
        with_ext_attrs: s.boolean("Whether the response should include extended attributes."),
        with_permission: s.boolean("Whether the response should include operation permissions."),
      },
      {
        anyOf: [{ required: ["file_id"] }, { required: ["link_id"] }, { required: ["url"] }],
        optional: ["file_id", "link_id", "url", "with_drive", "with_ext_attrs", "with_permission"],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "read_file",
    operationType: "read",
    description:
      "Read a WPS cloud document as Markdown, plain text, structured KDC data, or spreadsheet cells according to its format.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.get_sheets_info", "wps_mcp.update_range_data"],
    inputSchema: s.object(
      "At least one WPS file selector and format-specific reading options. When several selectors are supplied, WPS prioritizes url, then link_id, then file_id.",
      {
        ...fileSelectorProperties,
        format: s.stringEnum("The output format for supported text documents.", ["markdown", "plain", "kdc"]),
        enable_upload_medias: s.boolean(
          "Whether extracted media should be uploaded and returned as temporary download URLs.",
        ),
        sheet_id: s.number("The numeric spreadsheet sheet ID. It takes priority over sheet_name."),
        sheet_name: s.string("The spreadsheet sheet name."),
        sheet_range: s.object(
          "A zero-based inclusive spreadsheet cell range.",
          {
            row_from: s.number("The zero-based first row."),
            row_to: s.number("The zero-based last row, inclusive."),
            col_from: s.number("The zero-based first column."),
            col_to: s.number("The zero-based last column, inclusive."),
          },
          { optional: ["row_from", "row_to", "col_from", "col_to"] },
        ),
        task_id: s.string("The task ID returned by a previous incomplete read request."),
      },
      {
        anyOf: [{ required: ["file_id"] }, { required: ["link_id"] }, { required: ["url"] }],
        optional: [
          "file_id",
          "link_id",
          "url",
          "format",
          "enable_upload_medias",
          "sheet_id",
          "sheet_name",
          "sheet_range",
          "task_id",
        ],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "create_file_with_content",
    operationType: "write",
    description: "Create a WPS document, PDF, spreadsheet, or smart sheet and populate it with JSON-friendly content.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.read_file"],
    inputSchema: s.object(
      "The new WPS file name, type, location, and format-specific content.",
      {
        name: s.nonEmptyString("The complete file name, such as Weekly Report.docx."),
        file_extension: s.stringEnum("The file extension without a leading dot.", [
          "otl",
          "docx",
          "md",
          "pdf",
          "xls",
          "xlsx",
          "ksheet",
          "dbt",
        ]),
        content: s.string("UTF-8 Markdown content for OTL, DOCX, MD, or PDF files."),
        drive_id: s.nonEmptyString("The destination WPS drive ID. Defaults to the personal drive."),
        parent_id: s.nonEmptyString("The destination folder ID. Defaults to the root folder 0."),
        rangeData: s.array(
          "Spreadsheet cell ranges to populate.",
          s.looseObject("A WPS spreadsheet range with coordinates and a formula or value."),
        ),
        fields: s.array(
          "Smart sheet field definitions.",
          s.looseObject("A smart sheet field containing at least a name and type."),
        ),
        records: s.array("Smart sheet records.", s.looseObject("A smart sheet record containing a fields object.")),
        sheet_name: s.string("The destination spreadsheet or smart sheet name."),
      },
      {
        optional: ["content", "drive_id", "parent_id", "rangeData", "fields", "records", "sheet_name"],
      },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "create_folder",
    operationType: "write",
    description: "Create a folder in WPS, defaulting to the personal cloud document root.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.list_files"],
    inputSchema: s.object(
      "The destination and name for a new WPS folder.",
      {
        drive_id: s.nonEmptyString("The destination WPS drive ID. Defaults to the personal drive."),
        parent_id: s.nonEmptyString(
          "The parent folder ID. Omit for the personal cloud root; 0 refers to the root of the specified drive.",
        ),
        name: s.nonEmptyString("The folder name without a file extension."),
        on_name_conflict: s.stringEnum(
          "How WPS should handle an existing name. Defaults to rename; reuse returns the existing folder.",
          ["fail", "rename", "reuse"],
        ),
        parent_path: s.array(
          "Relative folder path segments that WPS should create when missing.",
          s.nonEmptyString("A folder name in the relative path."),
        ),
      },
      { optional: ["drive_id", "parent_id", "on_name_conflict", "parent_path"] },
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "get_sheets_info",
    operationType: "read",
    description: "Get worksheet names, IDs, and metadata for a WPS spreadsheet file.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.get_range_data", "wps_mcp.update_range_data"],
    inputSchema: fileSelectorObject("At least one WPS spreadsheet file selector.", {}),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "get_range_data",
    operationType: "read",
    description: "Read cell values in a zero-based rectangular range from a WPS spreadsheet worksheet.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.update_range_data"],
    inputSchema: fileSelectorObject(
      "Spreadsheet file selector, optional worksheet ID, and zero-based rectangular range.",
      {
        worksheet_id: s.number("The numeric worksheet ID from get_sheets_info."),
        range: s.requiredObject("A zero-based inclusive rectangular range {rowFrom, rowTo, colFrom, colTo}.", {
          rowFrom: s.number("The zero-based start row."),
          rowTo: s.number("The zero-based end row, inclusive."),
          colFrom: s.number("The zero-based start column."),
          colTo: s.number("The zero-based end column, inclusive."),
        }),
        response_mode: s.stringEnum(
          "Response shape: display values only, structured values without styles, or full cell metadata.",
          ["display", "structured", "full"],
        ),
      },
      ["worksheet_id", "response_mode"],
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "get_typed_value",
    operationType: "read",
    description: "Read typed cell values (double, date, string, or empty) from an A1 range in a WPS spreadsheet.",
    requiredScopes: [],
    inputSchema: fileSelectorObject("Spreadsheet file selector, worksheet ID, and A1 cell range.", {
      worksheet_id: s.number("The numeric worksheet ID."),
      range: s.nonEmptyString("An A1 cell range such as B2:B10."),
    }),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "find_range_data",
    operationType: "read",
    description: "Find and filter matching rows or cells inside a WPS spreadsheet range.",
    requiredScopes: [],
    inputSchema: fileSelectorObject(
      "Spreadsheet file selector, worksheet ID, search range, and optional filters or pagination.",
      {
        worksheet_id: s.number("The numeric worksheet ID."),
        range: s.looseObject("The target range object to search within."),
        filter: s.looseObject("Filter criteria for matching cells."),
        ignore_hidden_cell: s.boolean("Whether to ignore hidden cells. Defaults to false."),
        option_cols: s.array(
          "Zero-based column indices relative to range to return.",
          s.integer("A zero-based relative column index."),
        ),
        page: s.object(
          "Pagination settings for matched rows.",
          {
            page: s.integer("One-based page number.", { minimum: 1 }),
            page_size: s.integer("Number of items per page (default 500, max 5000).", {
              minimum: 1,
              maximum: 5000,
            }),
          },
          { optional: ["page", "page_size"] },
        ),
        show_total: s.boolean("Whether to include total matched count. Defaults to false."),
      },
      ["filter", "ignore_hidden_cell", "option_cols", "page", "show_total"],
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "update_range_data",
    operationType: "write",
    description: "Update spreadsheet cell values, formulas, formatting, merges, or cell pictures in a WPS worksheet.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.get_range_data"],
    inputSchema: fileSelectorObject(
      "Spreadsheet file selector, optional worksheet ID, and range update operations.",
      {
        worksheet_id: s.number("The numeric worksheet ID."),
        rangeData: s.array(
          "List of cell range update operations.",
          s.looseObject(
            "A range update operation with zero-based inclusive bounds.",
            {
              opType: s.stringEnum("The range operation type.", ["formula", "format", "merge", "picture"]),
              rowFrom: s.number("The zero-based start row."),
              rowTo: s.number("The zero-based end row, inclusive."),
              colFrom: s.number("The zero-based start column."),
              colTo: s.number("The zero-based end column, inclusive."),
              formula: s.string(
                'Scalar cell value string (e.g. "4.5") or spreadsheet formula (e.g. "=SUM(A1:A5)") applied to every cell in the range when opType is formula. Do not pass a JSON 2D array string; use separate rangeData items for distinct cell values.',
              ),
              type: s.string("Merge mode such as MergeCenter when opType is merge."),
              xf: s.looseObject("Cell formatting options when opType is format."),
              cellPicInfo: s.looseObject("Image payload when opType is picture."),
            },
            { required: ["opType", "rowFrom", "rowTo", "colFrom", "colTo"] },
          ),
        ),
      },
      ["worksheet_id"],
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "range_data_batch_update",
    operationType: "write",
    description: "Batch-update spreadsheet cell ranges using snake_case cell_operation_type_* operations.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.get_range_data"],
    inputSchema: fileSelectorObject("Spreadsheet file selector, worksheet ID, and batch range operations.", {
      worksheet_id: s.number("The numeric worksheet ID."),
      range_data: s.array(
        "List of batch cell operations with zero-based col_from/col_to/row_from/row_to and op_type.",
        s.looseObject(
          "A batch cell range operation.",
          {
            op_type: s.stringEnum("The batch operation type.", [
              "cell_operation_type_formula",
              "cell_operation_type_picture",
              "cell_operation_type_format",
              "cell_operation_type_merge",
            ]),
            row_from: s.number("The zero-based start row index."),
            row_to: s.number("The zero-based end row index, inclusive."),
            col_from: s.number("The zero-based start column index."),
            col_to: s.number("The zero-based end column index, inclusive."),
          },
          { required: ["op_type", "row_from", "row_to", "col_from", "col_to"] },
        ),
      ),
    }),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "insert_rows_cols",
    operationType: "write",
    description: "Insert rows or columns in a WPS spreadsheet worksheet.",
    requiredScopes: [],
    inputSchema: fileSelectorObject(
      "Spreadsheet file selector, worksheet ID, insertion axis, and zero-based range indices.",
      {
        worksheet_id: s.number("The numeric worksheet ID."),
        type: s.stringEnum("Whether to insert rows or columns.", ["row", "col"]),
        row_from: s.number("The zero-based start row index (required when type is row)."),
        row_to: s.number("The zero-based end row index (required when type is row)."),
        col_from: s.number("The zero-based start column index (required when type is col)."),
        col_to: s.number("The zero-based end column index (required when type is col)."),
      },
      ["row_from", "row_to", "col_from", "col_to"],
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "clear_range",
    operationType: "destructive",
    description: "Clear cell contents, formatting, or comments in an A1 range of a WPS spreadsheet.",
    requiredScopes: [],
    inputSchema: fileSelectorObject(
      "Spreadsheet file selector, worksheet ID, A1 range, and what to clear.",
      {
        worksheet_id: s.number("The numeric worksheet ID."),
        range: s.nonEmptyString("An A1 cell range to clear, such as A1:C10."),
        clear_contents: s.boolean("Whether to clear cell values and formulas. Defaults to true."),
        clear_formats: s.boolean("Whether to clear cell formatting. Defaults to true."),
        clear_comments: s.boolean("Whether to clear cell comments. Defaults to true."),
      },
      ["clear_contents", "clear_formats", "clear_comments"],
    ),
    outputSchema: dynamicToolOutputSchema,
  }),
  defineProviderAction("wps_mcp", {
    name: "list_tools",
    operationType: "read",
    description:
      "Discover the current WPS document, spreadsheet, presentation, PDF, and workspace MCP tools with their live input schemas.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.call_tool"],
    inputSchema: s.object(
      "Optional filters and response options for discovering WPS MCP tools.",
      {
        prefix: s.nonEmptyString("Optional case-insensitive tool name prefix filter, such as sheet. or dbsheet.."),
        query: s.nonEmptyString(
          "Optional case-insensitive substring filter matched against tool names and descriptions.",
        ),
        include_schemas: s.boolean(
          "Whether to include each tool's inputSchema. Defaults to true; set false for compact discovery.",
        ),
        limit: s.positiveInteger("Optional maximum number of matching tools to return."),
      },
      { optional: ["prefix", "query", "include_schemas", "limit"] },
    ),
    outputSchema: s.object(
      "The current WPS MCP tool catalog.",
      {
        tools: s.array("Tools currently exposed to the connected WPS MCP account.", mcpToolSummarySchema),
        total: s.nonNegativeInteger(
          "Total number of matching tools before limit is applied (returned when limit is set).",
        ),
      },
      { optional: ["total"] },
    ),
  }),
  defineProviderAction("wps_mcp", {
    name: "call_tool",
    operationType: "destructive",
    description:
      "Call a current WPS MCP tool with JSON arguments after checking its live schema and behavior annotations.",
    requiredScopes: [],
    followUpActions: ["wps_mcp.list_tools"],
    inputSchema: s.object(
      "Input for invoking one current WPS MCP tool.",
      {
        toolName: s.nonEmptyString("The exact tool name returned by list_tools."),
        arguments: s.looseObject("JSON arguments matching the inputSchema returned for the selected tool."),
      },
      { optional: ["arguments"] },
    ),
    outputSchema: s.requiredObject("The normalized result returned by the WPS MCP tool.", {
      result: s.unknown(
        "The tool result. Structured content or a single JSON object text is returned as an object; other content envelopes remain intact.",
      ),
    }),
  }),
];
function fileSelectorObject(
  description: string,
  properties: Record<string, JsonSchema>,
  optional: readonly string[] = [],
) {
  return s.object(
    description,
    {
      ...fileSelectorProperties,
      ...properties,
    },
    {
      anyOf: [{ required: ["file_id"] }, { required: ["link_id"] }, { required: ["url"] }],
      optional: ["file_id", "link_id", "url", ...optional],
    },
  );
}
