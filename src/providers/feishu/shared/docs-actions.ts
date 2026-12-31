import type { ActionDefinition } from "../../../core/types.ts";

import { s } from "../../../core/json-schema.ts";
import { defineProviderAction } from "../../../core/provider-definition.ts";
const feishuDocsProviderScopes = {
  create: "docx:document:create",
  read: "docx:document:readonly",
  write: "docx:document:write_only",
  search: "search:docs:read",
};
const documentIdSchema = s.string("The document ID from a Feishu docx URL, without the URL path or query.", {
  minLength: 1,
});
const documentFormatSchema = s.stringEnum("The document content format.", ["xml", "markdown"]);
const documentFields = {
  document_id: s.string("The Feishu document ID."),
  revision_id: s.integer("The current document revision ID."),
  title: s.string("The document title."),
  content: s.string("The document content in the requested format."),
  url: s.string("The Feishu URL for the document."),
};
const looseDocumentSchema = s.looseObject("The document payload returned by Feishu.", documentFields);
const documentOutputSchema = s.object(
  "A Feishu document operation result.",
  {
    document: {
      ...looseDocumentSchema,
      description: "The returned document payload.",
    },
  },
  {
    optional: [],
  },
);
const creationOutputSchema = s.requiredObject("The document creation status and result.", {
  taskId: s.nullable(s.string("The task ID to poll; null when creation completed synchronously.")),
  status: s.stringEnum("The document creation state.", ["processing", "succeeded", "failed", "expired"]),
  document: s.nullable(looseDocumentSchema),
  pollAfterMs: s.nullable(s.integer("The suggested delay before the next status request.")),
  failure: s.nullable(s.looseObject("The upstream failure code and message, if creation failed.")),
});
const taskOutputSchema = s.looseRequiredObject(
  "A Feishu document background task result.",
  {
    taskId: s.string("The task ID used to query the operation status."),
    status: s.string("The current task status."),
    historyVersionId: s.string("The history version involved in the operation."),
    pollAfterMs: s.integer("The recommended delay before checking status again."),
    failedBlockTokens: s.array(
      "Block tokens that failed during a partially successful operation.",
      s.string("A failed block token."),
    ),
  },
  {
    optional: ["taskId", "status", "historyVersionId", "pollAfterMs", "failedBlockTokens"],
  },
);
export function createFeishuDocsActions(service: string): readonly ActionDefinition[] {
  return [
    defineProviderAction(service, {
      name: "create_document",
      asyncLifecycle: {
        startActionId: `${service}.create_document`,
        statusActionId: `${service}.get_document_creation`,
      },
      operationType: "write",
      description:
        "Create a Feishu document from Docx XML or Markdown content, optionally inside a folder or Wiki node.",
      requiredScopes: [feishuDocsProviderScopes.create],
      providerPermissions: [feishuDocsProviderScopes.create],
      inputSchema: s.object(
        "Provide the content and destination for the new document.",
        {
          content: s.string("The complete document content in the selected format.", {
            minLength: 1,
          }),
          title: s.string(
            "A document title to prepend to the content. For XML, the title is escaped before insertion.",
            { minLength: 1 },
          ),
          format: documentFormatSchema,
          parentToken: s.string("The destination folder token or Wiki node token.", {
            minLength: 1,
          }),
          parentPosition: s.string(
            "A named destination position such as `my_library`; do not combine it with `parentToken`.",
            { minLength: 1 },
          ),
          referenceMap: s.looseObject("A reference map used to preserve rich HTML5-block resources."),
        },
        {
          optional: ["title", "format", "parentToken", "parentPosition", "referenceMap"],
        },
      ),
      outputSchema: creationOutputSchema,
    }),
    defineProviderAction(service, {
      name: "get_document_creation",
      operationType: "read",
      description:
        "Get a document creation task status and its completed document. Do not repeat creation while the task is processing.",
      requiredScopes: [feishuDocsProviderScopes.create],
      providerPermissions: [feishuDocsProviderScopes.create],
      asyncLifecycle: {
        startActionId: `${service}.create_document`,
        statusActionId: `${service}.get_document_creation`,
      },
      inputSchema: s.requiredObject("Identify the document creation task.", {
        taskId: s.nonEmptyString("The task ID returned by create_document."),
      }),
      outputSchema: creationOutputSchema,
    }),
    defineProviderAction(service, {
      name: "fetch_document",
      operationType: "read",
      description:
        "Fetch a Feishu document as Docx XML or Markdown, with optional structural detail and partial-read selection.",
      requiredScopes: [feishuDocsProviderScopes.read],
      providerPermissions: [feishuDocsProviderScopes.read],
      inputSchema: s.object(
        "Identify the document and choose how much content to fetch.",
        {
          documentId: documentIdSchema,
          format: documentFormatSchema,
          detail: s.stringEnum("The structural detail included in XML output.", ["simple", "with_ids", "full"]),
          lang: s.string("The language used to display cited users, such as `zh-CN`.", {
            minLength: 1,
          }),
          revisionId: s.integer("The document revision ID; omit to read the latest revision.", {
            minimum: 1,
          }),
          scope: s.stringEnum("The portion of the document to read.", [
            "full",
            "outline",
            "range",
            "keyword",
            "section",
          ]),
          startBlockId: s.string("The first block ID for range or section reads.", {
            minLength: 1,
          }),
          endBlockId: s.string("The final block ID for a range read; `-1` means the end of the document.", {
            minLength: 1,
          }),
          keyword: s.string("The query used by keyword reads.", { minLength: 1 }),
          contextBefore: s.integer("The number of top-level sibling blocks to include before a partial match.", {
            minimum: 0,
          }),
          contextAfter: s.integer("The number of top-level sibling blocks to include after a partial match.", {
            minimum: 0,
          }),
          maxDepth: s.integer(
            "The maximum subtree depth; `-1` means unlimited and `0` means the selected block only.",
            { minimum: -1 },
          ),
        },
        {
          optional: [
            "format",
            "detail",
            "lang",
            "revisionId",
            "scope",
            "startBlockId",
            "endBlockId",
            "keyword",
            "contextBefore",
            "contextAfter",
            "maxDepth",
          ],
        },
      ),
      outputSchema: s.requiredObject("A fetched Feishu document.", {
        document: s.looseObject("The returned document payload.", {
          ...documentFields,
          embeddedSheets: s.array(
            "Embedded sheets in document order, when present in fetch_document.",
            s.requiredObject("Use both IDs with get_cells or just spreadsheetId with get_workbook.", {
              spreadsheetId: s.nonEmptyString("The workbook ID."),
              sheetId: s.nonEmptyString("The sub-sheet ID."),
            }),
          ),
        }),
      }),
    }),
    defineProviderAction(service, {
      name: "update_document",
      operationType: "destructive",
      description:
        "Update a Feishu document with a high-level text or block operation instead of manually orchestrating docx block APIs.",
      requiredScopes: [feishuDocsProviderScopes.write, feishuDocsProviderScopes.read],
      providerPermissions: [feishuDocsProviderScopes.write, feishuDocsProviderScopes.read],
      inputSchema: s.object(
        "Identify the document and describe one update operation.",
        {
          documentId: documentIdSchema,
          command: s.stringEnum("The document update operation.", [
            "replace_text",
            "delete_blocks",
            "insert_after",
            "copy_after",
            "replace_block",
            "move_after",
            "overwrite",
            "append",
          ]),
          format: documentFormatSchema,
          content: s.string("The replacement, inserted, or appended document content."),
          pattern: s.string("The text matched by `replace_text`."),
          blockId: s.nonEmptyString(
            "The target block ID, or comma-separated block IDs for `replace_block` and `delete_blocks`; cannot be combined with a block range.",
          ),
          startBlockId: s.nonEmptyString(
            "The inclusive start of a sibling block range for `replace_block` or `delete_blocks`; requires endBlockId. `0` means document start.",
          ),
          endBlockId: s.nonEmptyString(
            "The inclusive end of a sibling block range for `replace_block` or `delete_blocks`; requires startBlockId. `-1` means document end.",
          ),
          sourceBlockIds: s.array(
            "The source block IDs used by copy or move operations.",
            s.nonEmptyString("A source block ID."),
            { minItems: 1 },
          ),
          revisionId: s.integer("The base document revision ID; `-1` means the latest revision.", {
            minimum: -1,
          }),
          referenceMap: s.looseObject("A reference map accompanying rich content in supported write operations."),
        },
        {
          optional: [
            "format",
            "content",
            "pattern",
            "blockId",
            "startBlockId",
            "endBlockId",
            "sourceBlockIds",
            "revisionId",
            "referenceMap",
          ],
        },
      ),
      outputSchema: documentOutputSchema,
    }),
    defineProviderAction(service, {
      name: "search_documents",
      operationType: "read",
      description: "Search Feishu documents, Wiki nodes, spreadsheets, Base apps, files, folders, and slides.",
      requiredScopes: [feishuDocsProviderScopes.search],
      providerPermissions: [feishuDocsProviderScopes.search],
      inputSchema: s.object(
        "Provide a search query, optional document and Wiki filters, and pagination.",
        {
          query: s.string("The search text; it may be empty when filters are provided.", {
            maxLength: 30,
          }),
          docFilter: s.looseObject("The Search v2 document filter, such as folder_tokens, doc_types, or time ranges."),
          wikiFilter: s.looseObject("The Search v2 Wiki filter, such as space_ids, doc_types, or time ranges."),
          pageSize: s.positiveInteger("The number of results to return, from 1 to 20.", {
            maximum: 20,
          }),
          pageToken: s.string("The pagination token returned by a previous search.", {
            minLength: 1,
          }),
        },
        {
          optional: ["query", "docFilter", "wikiFilter", "pageSize", "pageToken"],
        },
      ),
      outputSchema: s.object(
        "A page of matching Feishu resources.",
        {
          results: s.array(
            "The matching resources.",
            s.looseObject("A Search v2 result with title, type, metadata, and URL fields."),
          ),
          total: s.integer("The total number of matches reported by Feishu."),
          hasMore: s.boolean("Whether another page is available."),
          pageToken: s.string("The pagination token for the next page."),
          notice: s.string("An optional search notice returned by Feishu."),
        },
        {
          optional: ["total", "pageToken", "notice"],
        },
      ),
    }),
    defineProviderAction(service, {
      name: "list_document_history",
      operationType: "read",
      description: "List historical versions of a Feishu docx document.",
      requiredScopes: [feishuDocsProviderScopes.read],
      providerPermissions: [feishuDocsProviderScopes.read],
      inputSchema: s.object(
        "Identify the document and page through its history.",
        {
          documentId: documentIdSchema,
          pageSize: s.positiveInteger("The number of history entries to return, from 1 to 20.", {
            maximum: 20,
          }),
          pageToken: s.string("The pagination token returned by the previous page.", {
            minLength: 1,
          }),
        },
        {
          optional: ["pageSize", "pageToken"],
        },
      ),
      outputSchema: s.object(
        "A page of document history entries.",
        {
          entries: s.array(
            "The document history entries.",
            s.looseObject("A document history entry returned by Feishu."),
          ),
          hasMore: s.boolean("Whether another page is available."),
          pageToken: s.string("The pagination token for the next page."),
        },
        {
          optional: ["pageToken"],
        },
      ),
    }),
    defineProviderAction(service, {
      name: "revert_document",
      operationType: "destructive",
      description: "Revert a Feishu docx document to a historical version and return the background task state.",
      requiredScopes: [feishuDocsProviderScopes.write, feishuDocsProviderScopes.read],
      providerPermissions: [feishuDocsProviderScopes.write, feishuDocsProviderScopes.read],
      inputSchema: s.object(
        "Identify the document and history version to restore.",
        {
          documentId: documentIdSchema,
          historyVersionId: s.string("The positive history version ID returned by `list_document_history`.", {
            minLength: 1,
          }),
          waitTimeoutMs: s.integer(
            "How long Feishu should wait for the revert before returning, from 0 to 30000 milliseconds.",
            { minimum: 0, maximum: 30000 },
          ),
        },
        {
          optional: ["waitTimeoutMs"],
        },
      ),
      outputSchema: taskOutputSchema,
    }),
    defineProviderAction(service, {
      name: "get_document_revert_status",
      operationType: "read",
      description: "Get the status of a Feishu document history revert task.",
      requiredScopes: [feishuDocsProviderScopes.read],
      providerPermissions: [feishuDocsProviderScopes.read],
      inputSchema: s.object(
        "Identify the document and revert task.",
        {
          documentId: documentIdSchema,
          taskId: s.string("The task ID returned by `revert_document`.", { minLength: 1 }),
        },
        {
          optional: [],
        },
      ),
      outputSchema: taskOutputSchema,
    }),
  ];
}
