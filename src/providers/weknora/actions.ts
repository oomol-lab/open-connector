import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "weknora";

// Official WeKnora API key capabilities from internal/types/tenant_api_key.go.
const capabilityRetrieve = "retrieve";
const capabilityIngest = "ingest";
const capabilityManageKbs = "manage_kbs";
const capabilityChat = "chat";
const capabilityReadAgents = "read_agents";

const knowledgeBaseIdSchema = s.nonEmptyString("The WeKnora knowledge base ID.");
const knowledgeIdSchema = s.nonEmptyString("The WeKnora knowledge (document) ID.");
const chunkIdSchema = s.nonEmptyString("The WeKnora chunk ID.");
const tagIdSchema = s.nonEmptyString("The WeKnora tag ID (UUID or integer seq_id).");
const sessionIdSchema = s.nonEmptyString("The WeKnora chat session ID.");
const wikiSlugSchema = s.nonEmptyString(
  "The wiki page slug path relative to the knowledge base, for example overview or entity/acme-corp.",
);

const pageSchema = s.positiveInteger("Page number (1-indexed). Defaults to 1.");
const pageSizeSchema = s.positiveInteger("Number of items per page (1 to 100).", { maximum: 100 });
const resourceUrlsSchema = s.stringEnum(
  "How image and file references in responses are formatted: handle keeps resource:// handles, public rewrites them to temporary direct links when supported.",
  ["handle", "public"],
);

const rerankOptionsSchema = s.object(
  "Optional rerank override settings.",
  {
    enabled: s.boolean("Set to false to disable reranking and preserve recall order."),
    modelId: s.nonEmptyString("Optional rerank model ID from the workspace."),
    topK: s.positiveInteger("Maximum number of results to retain after reranking (1 to 200).", { maximum: 200 }),
    threshold: s.number("Minimum rerank relevance score threshold."),
  },
  { optional: ["enabled", "modelId", "topK", "threshold"] },
);

const knowledgeBaseSchema = s.looseObject("A WeKnora knowledge base resource.", {
  id: s.string("The unique knowledge base ID."),
  name: s.string("The knowledge base display name."),
  type: s.string("The knowledge base type: document, faq, or wiki."),
  description: s.string("The knowledge base description."),
  tenant_id: s.integer("The owning workspace ID."),
  embedding_model_id: s.string("The bound embedding model ID."),
  summary_model_id: s.string("The bound summary model ID."),
  created_at: s.dateTime("Creation timestamp."),
  updated_at: s.dateTime("Last update timestamp."),
});

const knowledgeSchema = s.looseObject("A WeKnora knowledge (document) entry.", {
  id: s.string("The unique knowledge ID."),
  knowledge_base_id: s.string("The parent knowledge base ID."),
  title: s.string("The document title."),
  description: s.string("The document summary or description."),
  type: s.string("The ingestion source type (for example file, url, or manual)."),
  file_name: s.string("The stored file name."),
  file_type: s.string("The detected file extension or type."),
  folder_path: s.string("The relative folder path inside the knowledge base."),
  parse_status: s.string("The parsing status: pending, processing, completed, or failed."),
  created_at: s.dateTime("Creation timestamp."),
  updated_at: s.dateTime("Last update timestamp."),
});

const searchResultSchema = s.looseObject("A WeKnora retrieval result chunk.", {
  id: s.string("The matched chunk ID."),
  content: s.string("The matched passage text."),
  knowledge_id: s.string("The source knowledge ID."),
  knowledge_base_id: s.string("The source knowledge base ID."),
  knowledge_title: s.string("The source document title."),
  chunk_type: s.string("The chunk type (for example text, image_ocr, or faq)."),
  score: s.number("The relevance or similarity score."),
});

const chunkSchema = s.looseObject("A WeKnora document chunk.", {
  id: s.string("The unique chunk ID."),
  knowledge_id: s.string("The owning knowledge ID."),
  knowledge_base_id: s.string("The owning knowledge base ID."),
  content: s.string("The chunk text content."),
  chunk_index: s.integer("The zero-based position of the chunk within the document."),
  chunk_type: s.string("The chunk type."),
  is_enabled: s.boolean("Whether the chunk is enabled for retrieval."),
  content_revision: s.integer("The optimistic concurrency revision of the chunk content."),
});

const tagSchema = s.looseObject("A WeKnora knowledge base tag.", {
  id: s.string("The tag UUID."),
  seq_id: s.integer("The integer tag sequence ID."),
  knowledge_base_id: s.string("The parent knowledge base ID."),
  name: s.string("The tag name."),
  color: s.string("The display color."),
  sort_order: s.integer("The display sort order."),
});

const faqEntrySchema = s.looseObject("A WeKnora FAQ entry.", {
  id: s.integer("The FAQ entry sequence ID."),
  standard_question: s.string("The canonical question."),
  similar_questions: s.array("Alternative phrasings of the question.", s.string("A similar question.")),
  negative_questions: s.array("Negative example questions.", s.string("A negative question.")),
  answers: s.array("Configured answers for this FAQ entry.", s.string("An answer.")),
  answer_strategy: s.string("Answer selection strategy: all or random."),
  is_enabled: s.boolean("Whether the FAQ entry is enabled."),
  is_recommended: s.boolean("Whether the FAQ entry is marked as recommended."),
});

const wikiPageSchema = s.looseObject("A WeKnora wiki page.", {
  id: s.string("The wiki page UUID."),
  knowledge_base_id: s.string("The owning knowledge base ID."),
  slug: s.string("The unique page slug within the knowledge base."),
  title: s.string("The page title."),
  page_type: s.string("The wiki page type."),
  status: s.string("The wiki page status."),
  content: s.string("The Markdown body of the wiki page."),
  summary: s.string("The one-line summary."),
});

const wikiSearchHitSchema = s.looseObject("A cross-KB wiki search hit.", {
  id: s.string("The wiki page UUID."),
  knowledge_base_id: s.string("The owning knowledge base ID."),
  slug: s.string("The wiki page slug."),
  title: s.string("The wiki page title."),
  page_type: s.string("The wiki page type."),
  summary: s.string("The page summary."),
  match_snippet: s.string("A short snippet around the first body match, when matched in content."),
});

const agentSchema = s.looseObject("A WeKnora custom or built-in agent.", {
  id: s.string("The agent ID."),
  name: s.string("The agent name."),
  description: s.string("The agent description."),
  is_builtin: s.boolean("Whether the agent is built in."),
});

const sessionSchema = s.looseObject("A WeKnora conversation session.", {
  id: s.string("The unique session ID."),
  title: s.string("The session title."),
  description: s.string("The session description."),
  tenant_id: s.integer("The owning workspace ID."),
  is_pinned: s.boolean("Whether the session is pinned."),
  created_at: s.dateTime("Creation timestamp."),
  updated_at: s.dateTime("Last update timestamp."),
});

const messageSchema = s.looseObject("A WeKnora chat message.", {
  id: s.string("The message ID."),
  session_id: s.string("The owning session ID."),
  role: s.string("The speaker role (for example user or assistant)."),
  content: s.string("The message text content."),
  is_completed: s.boolean("Whether generation finished for this message."),
  created_at: s.dateTime("Creation timestamp."),
});

const customMetadataValueSchema = s.union(
  [
    s.string("A string metadata value (up to 1000 characters)."),
    s.number("A numeric metadata value."),
    s.boolean("A boolean metadata value."),
    { type: "null" },
  ],
  { description: "A WeKnora custom metadata value." },
);

const listKnowledgeBases = defineProviderAction(service, {
  name: "list_knowledge_bases",
  operationType: "read",
  description: "List knowledge bases accessible to the connected WeKnora API key.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_knowledge_base", "weknora.list_knowledge", "weknora.search_knowledge"],
  inputSchema: s.object(
    "Optional filters for listing knowledge bases.",
    {
      agentId: s.nonEmptyString("Filter to knowledge bases visible to a specific shared agent."),
      agentSourceTenantId: s.positiveInteger("Source workspace ID when disambiguating a shared agent."),
      creator: s.stringEnum("Filter knowledge bases by creator relative to the caller.", ["mine", "others"]),
    },
    { optional: ["agentId", "agentSourceTenantId", "creator"] },
  ),
  outputSchema: s.object(
    "Knowledge bases visible to the connected workspace.",
    {
      knowledgeBases: s.array("Matching knowledge bases.", knowledgeBaseSchema),
      total: s.nullableInteger("Total count when provided by WeKnora."),
      page: s.nullableInteger("Current page number when provided by WeKnora."),
      pageSize: s.nullableInteger("Page size when provided by WeKnora."),
    },
    { required: ["knowledgeBases"] },
  ),
});

const getKnowledgeBase = defineProviderAction(service, {
  name: "get_knowledge_base",
  operationType: "read",
  description: "Fetch detailed configuration and metadata for a single WeKnora knowledge base.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.list_knowledge", "weknora.update_knowledge_base", "weknora.search_knowledge"],
  inputSchema: s.object(
    "Knowledge base lookup parameters.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      agentId: s.nonEmptyString("Optional shared agent ID granting read access to the knowledge base."),
    },
    { optional: ["agentId"] },
  ),
  outputSchema: s.object("The requested knowledge base.", {
    knowledgeBase: knowledgeBaseSchema,
  }),
});

const createKnowledgeBase = defineProviderAction(service, {
  name: "create_knowledge_base",
  operationType: "write",
  description: "Create a new document, FAQ, or wiki knowledge base in WeKnora.",
  requiredScopes: [capabilityManageKbs],
  followUpActions: [
    "weknora.create_knowledge_from_manual",
    "weknora.create_knowledge_from_url",
    "weknora.upload_knowledge_file",
  ],
  inputSchema: s.object(
    "Parameters for creating a knowledge base.",
    {
      name: s.nonWhitespaceString("Display name for the new knowledge base."),
      description: s.string("Optional description of the knowledge base."),
      type: s.stringEnum("Knowledge base type. Defaults to document.", ["document", "faq", "wiki"]),
      embeddingModelId: s.nonEmptyString("Optional embedding model ID configured in WeKnora."),
      summaryModelId: s.nonEmptyString("Optional summary model ID configured in WeKnora."),
      vectorStoreId: s.nonEmptyString("Optional vector store ID to bind at creation time."),
      chunkingConfig: s.unknownObject("Optional chunking_config settings object."),
      indexingStrategy: s.unknownObject("Optional indexing_strategy settings object."),
      vlmConfig: s.unknownObject("Optional vlm_config object for multimodal image understanding."),
      imageProcessingConfig: s.unknownObject("Optional image_processing_config settings object."),
      faqConfig: s.unknownObject("Optional faq_config settings object for FAQ knowledge bases."),
      wikiConfig: s.unknownObject("Optional wiki_config settings object for wiki knowledge bases."),
      extractConfig: s.unknownObject("Optional extract_config settings object for knowledge graph extraction."),
      autoTagConfig: s.unknownObject("Optional auto_tag_config settings object."),
      profileConfig: s.unknownObject("Optional profile_config settings object for AI knowledge base profiles."),
    },
    {
      optional: [
        "description",
        "type",
        "embeddingModelId",
        "summaryModelId",
        "vectorStoreId",
        "chunkingConfig",
        "indexingStrategy",
        "vlmConfig",
        "imageProcessingConfig",
        "faqConfig",
        "wikiConfig",
        "extractConfig",
        "autoTagConfig",
        "profileConfig",
      ],
    },
  ),
  outputSchema: s.object("The newly created knowledge base.", {
    knowledgeBase: knowledgeBaseSchema,
  }),
});

const updateKnowledgeBase = defineProviderAction(service, {
  name: "update_knowledge_base",
  operationType: "write",
  description: "Partially update a WeKnora knowledge base using PATCH semantics so omitted settings stay unchanged.",
  requiredScopes: [capabilityManageKbs],
  followUpActions: ["weknora.get_knowledge_base"],
  inputSchema: s.object(
    "Knowledge base fields to patch. Provide at least one field besides knowledgeBaseId.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      name: s.nonWhitespaceString("Updated knowledge base name."),
      description: s.string("Updated description. Pass an empty string to clear it."),
      embeddingModelId: s.nonEmptyString("Embedding model ID (cannot be changed after documents exist)."),
      summaryModelId: s.nonEmptyString("Summary model ID."),
      storageBackendId: s.nonEmptyString("Storage backend instance ID."),
      chunkingConfig: s.unknownObject("Partial chunking_config fields to update."),
      indexingStrategy: s.unknownObject("Partial indexing_strategy switches to update."),
      vlmConfig: s.unknownObject("Partial vlm_config fields to update."),
      imageProcessingConfig: s.unknownObject("Partial image_processing_config fields to update."),
      faqConfig: s.unknownObject("Partial faq_config fields to update."),
      wikiConfig: s.unknownObject("Partial wiki_config fields to update."),
      autoTagConfig: s.unknownObject("Partial auto_tag_config fields to update."),
      profileConfig: s.unknownObject("Partial profile_config fields to update."),
      extractConfig: s.unknownObject("Partial extract_config fields to update."),
      questionGenerationConfig: s.unknownObject("Partial question_generation_config fields to update."),
    },
    {
      optional: [
        "name",
        "description",
        "embeddingModelId",
        "summaryModelId",
        "storageBackendId",
        "chunkingConfig",
        "indexingStrategy",
        "vlmConfig",
        "imageProcessingConfig",
        "faqConfig",
        "wikiConfig",
        "autoTagConfig",
        "profileConfig",
        "extractConfig",
        "questionGenerationConfig",
      ],
    },
  ),
  outputSchema: s.object("The updated knowledge base.", {
    knowledgeBase: knowledgeBaseSchema,
  }),
});

const deleteKnowledgeBase = defineProviderAction(service, {
  name: "delete_knowledge_base",
  operationType: "destructive",
  description: "Permanently delete a WeKnora knowledge base and its indexed contents.",
  requiredScopes: [capabilityManageKbs],
  inputSchema: s.requiredObject("Parameters for deleting a knowledge base.", {
    knowledgeBaseId: knowledgeBaseIdSchema,
  }),
  outputSchema: s.object(
    "Deletion confirmation.",
    {
      deleted: s.literal(true, { description: "Always true when deletion succeeds." }),
      knowledgeBaseId: knowledgeBaseIdSchema,
      message: s.string("Optional status message returned by WeKnora."),
    },
    { required: ["deleted", "knowledgeBaseId"] },
  ),
});

const listKnowledge = defineProviderAction(service, {
  name: "list_knowledge",
  operationType: "read",
  description: "List documents and knowledge entries in a WeKnora knowledge base with filtering and pagination.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_knowledge", "weknora.list_chunks"],
  inputSchema: s.object(
    "Query filters for listing knowledge entries in a knowledge base.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      page: pageSchema,
      pageSize: pageSizeSchema,
      tagIds: s.stringArray("Filter by tag IDs (OR semantics)."),
      keyword: s.nonEmptyString("Keyword substring filter."),
      fileType: s.nonEmptyString("Filter by file extension or type (for example pdf or md)."),
      parseStatus: s.stringEnum("Filter by parsing status, including finalizing, cancelled, and deleting entries.", [
        "pending",
        "processing",
        "finalizing",
        "completed",
        "failed",
        "cancelled",
        "deleting",
      ]),
      source: s.nonEmptyString("Filter by ingestion source or channel (for example manual or url)."),
      startTime: s.dateTime("RFC 3339 lower bound on updated_at."),
      endTime: s.dateTime("RFC 3339 upper bound on updated_at."),
      folderPath: s.string("Filter by folder path relative to the knowledge base root. Empty string targets root."),
      folderRecursive: s.boolean("When used with folderPath, include documents in nested subfolders."),
      sortBy: s.stringEnum("Sort field.", ["created_at", "updated_at", "file_name"]),
      sortOrder: s.stringEnum("Sort direction.", ["asc", "desc"]),
    },
    {
      optional: [
        "page",
        "pageSize",
        "tagIds",
        "keyword",
        "fileType",
        "parseStatus",
        "source",
        "startTime",
        "endTime",
        "folderPath",
        "folderRecursive",
        "sortBy",
        "sortOrder",
      ],
    },
  ),
  outputSchema: s.object("Paginated knowledge entries.", {
    items: s.array("Knowledge entries on the requested page.", knowledgeSchema),
    total: s.nonNegativeInteger("Total matching knowledge entries."),
    page: s.positiveInteger("Current page number."),
    pageSize: s.positiveInteger("Number of items per page."),
  }),
});

const getKnowledge = defineProviderAction(service, {
  name: "get_knowledge",
  operationType: "read",
  description: "Get detailed metadata and parsing status for a single WeKnora knowledge entry.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.list_chunks", "weknora.update_knowledge", "weknora.reparse_knowledge"],
  inputSchema: s.requiredObject("Knowledge lookup parameters.", {
    knowledgeId: knowledgeIdSchema,
  }),
  outputSchema: s.object("The requested knowledge entry.", {
    knowledge: knowledgeSchema,
  }),
});

const searchKnowledgeFiles = defineProviderAction(service, {
  name: "search_knowledge_files",
  operationType: "read",
  description: "Search knowledge files across accessible knowledge bases by filename/title keyword or recent activity.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_knowledge", "weknora.search_knowledge"],
  inputSchema: s.object(
    "Cross-KB document search parameters. Provide keyword or set recent=true.",
    {
      keyword: s.nonWhitespaceString("Keyword to match against document titles and file names."),
      recent: s.boolean("Return recently updated documents when keyword is omitted."),
      fileTypes: s.stringArray("Optional list of file extensions to include (for example pdf, md)."),
      offset: s.nonNegativeInteger("Pagination offset."),
      limit: s.positiveInteger("Maximum number of files to return (1 to 100).", { maximum: 100 }),
      agentId: s.nonEmptyString("Optional shared agent scope."),
      agentSourceTenantId: s.positiveInteger("Source workspace ID for disambiguating a shared agent."),
    },
    {
      optional: ["keyword", "recent", "fileTypes", "offset", "limit", "agentId", "agentSourceTenantId"],
      anyOf: [{ required: ["keyword"] }, { required: ["recent"], properties: { recent: s.literal(true) } }],
    },
  ),
  outputSchema: s.object("Matching knowledge files.", {
    items: s.array("Matched knowledge entries.", knowledgeSchema),
    total: s.nonNegativeInteger("Total matching entries."),
    hasMore: s.boolean("Whether additional results exist beyond this page."),
  }),
});

const createKnowledgeFromManual = defineProviderAction(service, {
  name: "create_knowledge_from_manual",
  operationType: "write",
  description: "Create a manual Markdown knowledge document in a WeKnora knowledge base.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_knowledge", "weknora.update_manual_knowledge", "weknora.search_knowledge"],
  inputSchema: s.object(
    "Parameters for creating a manual Markdown document.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      title: s.nonWhitespaceString("Document title."),
      content: s.nonEmptyString("Markdown document content."),
      status: s.stringEnum("Publication state: publish indexes the document, draft keeps it out of search.", [
        "draft",
        "publish",
      ]),
      tagIds: s.stringArray("Optional tag IDs to associate with the document."),
      channel: s.nonEmptyString("Optional ingestion channel identifier."),
      processConfig: s.unknownObject("Optional KnowledgeProcessOverrides object."),
    },
    { optional: ["status", "tagIds", "channel", "processConfig"] },
  ),
  outputSchema: s.object("The created manual knowledge entry.", {
    knowledge: knowledgeSchema,
  }),
});

const createKnowledgeFromUrl = defineProviderAction(service, {
  name: "create_knowledge_from_url",
  operationType: "write",
  description: "Import a web page or remote file URL into a WeKnora knowledge base for asynchronous ingestion.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_knowledge", "weknora.list_chunks"],
  inputSchema: s.object(
    "Parameters for importing a URL into a knowledge base.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      url: s.url("The HTTP or HTTPS URL for WeKnora to fetch and ingest."),
      title: s.nonEmptyString("Optional title override."),
      fileName: s.nonEmptyString("Optional file name override (triggers file-download mode when given an extension)."),
      fileType: s.nonEmptyString("Optional file type override."),
      enableMultimodel: s.boolean("Whether to enable multimodal parsing for this import."),
      tagIds: s.stringArray("Optional tag IDs to associate with the document."),
      channel: s.nonEmptyString("Optional ingestion channel identifier."),
      processConfig: s.unknownObject("Optional KnowledgeProcessOverrides object."),
    },
    { optional: ["title", "fileName", "fileType", "enableMultimodel", "tagIds", "channel", "processConfig"] },
  ),
  outputSchema: s.object("The queued URL knowledge entry.", {
    knowledge: knowledgeSchema,
  }),
});

const uploadKnowledgeFile = defineProviderAction(service, {
  name: "upload_knowledge_file",
  operationType: "write",
  description:
    "Upload a file from local transit storage or a public HTTP/HTTPS URL into a WeKnora knowledge base for parsing and indexing.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_knowledge", "weknora.list_chunks"],
  inputSchema: s.requireExactlyOneProperty(
    s.object(
      "File upload parameters. Provide either file (a local transit file reference) or fileUrl (a public HTTP/HTTPS URL).",
      {
        knowledgeBaseId: knowledgeBaseIdSchema,
        file: s.transitFile("A file uploaded to the local transit file API."),
        fileUrl: s.url("A public HTTP/HTTPS URL to download and upload to WeKnora."),
        fileName: s.nonEmptyString(
          "Optional custom file name or relative folder path inside the knowledge base, for example docs/spec/design.md.",
        ),
        metadata: s.record(
          "Optional string-valued metadata stored with the knowledge entry.",
          s.string("Metadata value."),
        ),
        enableMultimodel: s.boolean("Whether to enable multimodal processing for this file."),
        tagIds: s.stringArray("Optional tag IDs to associate with the uploaded document."),
        channel: s.nonEmptyString("Optional ingestion channel identifier."),
        processConfig: s.unknownObject("Optional KnowledgeProcessOverrides object."),
      },
      {
        optional: ["file", "fileUrl", "fileName", "metadata", "enableMultimodel", "tagIds", "channel", "processConfig"],
      },
    ),
    ["file", "fileUrl"],
  ),
  outputSchema: s.object("The uploaded knowledge entry.", {
    knowledge: knowledgeSchema,
  }),
});

const updateKnowledge = defineProviderAction(service, {
  name: "update_knowledge",
  operationType: "write",
  description: "Update metadata such as title, summary description, or custom metadata on a WeKnora knowledge entry.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_knowledge"],
  inputSchema: s.object(
    "Metadata fields to update on a knowledge entry. Provide at least one field besides knowledgeId.",
    {
      knowledgeId: knowledgeIdSchema,
      title: s.nonEmptyString("Updated document title."),
      description: s.string("Updated manual summary. Pass an empty string to clear it."),
      customMetadata: s.record(
        "Replacement custom metadata object (up to 20 keys of string, number, boolean, or null values).",
        customMetadataValueSchema,
      ),
    },
    { optional: ["title", "description", "customMetadata"] },
  ),
  outputSchema: s.object("The updated knowledge entry.", {
    knowledge: knowledgeSchema,
  }),
});

const updateManualKnowledge = defineProviderAction(service, {
  name: "update_manual_knowledge",
  operationType: "write",
  description: "Replace the Markdown content and publish state of a manual WeKnora knowledge document.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_knowledge", "weknora.list_chunks"],
  inputSchema: s.object(
    "Parameters for updating a manual Markdown document.",
    {
      knowledgeId: knowledgeIdSchema,
      title: s.nonEmptyString("Optional updated title."),
      content: s.nonEmptyString("Complete replacement Markdown content."),
      status: s.stringEnum("Publication state: publish indexes changes, draft keeps them unindexed.", [
        "draft",
        "publish",
      ]),
    },
    { optional: ["title"] },
  ),
  outputSchema: s.object("The updated manual knowledge entry.", {
    knowledge: knowledgeSchema,
  }),
});

const reparseKnowledge = defineProviderAction(service, {
  name: "reparse_knowledge",
  operationType: "write",
  description: "Queue a WeKnora knowledge document for reparsing and re-indexing.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_knowledge"],
  inputSchema: s.object(
    "Parameters for reparsing a knowledge entry.",
    {
      knowledgeId: knowledgeIdSchema,
      processConfig: s.unknownObject("Optional KnowledgeProcessOverrides object for this reparse."),
    },
    { optional: ["processConfig"] },
  ),
  outputSchema: s.object(
    "Reparse submission result.",
    {
      knowledge: knowledgeSchema,
      message: s.string("Optional status message returned by WeKnora."),
    },
    { required: ["knowledge"] },
  ),
});

const deleteKnowledge = defineProviderAction(service, {
  name: "delete_knowledge",
  operationType: "destructive",
  description: "Submit an asynchronous deletion task for a WeKnora knowledge entry and its chunks.",
  requiredScopes: [capabilityIngest],
  inputSchema: s.requiredObject("Parameters for deleting a knowledge entry.", {
    knowledgeId: knowledgeIdSchema,
  }),
  outputSchema: s.object(
    "Deletion submission confirmation.",
    {
      deleted: s.literal(true, { description: "Always true when deletion is accepted." }),
      knowledgeId: knowledgeIdSchema,
      taskId: s.string("Background task ID when returned by WeKnora."),
      message: s.string("Optional status message returned by WeKnora."),
    },
    { required: ["deleted", "knowledgeId"] },
  ),
});

const searchKnowledge = defineProviderAction(service, {
  name: "search_knowledge",
  operationType: "read",
  description:
    "Search across one or more WeKnora knowledge bases or documents using WeKnora's full RAG retrieval pipeline (recall, rerank, merge, and truncation).",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_knowledge", "weknora.get_chunk"],
  inputSchema: s.requireAnyProperty(
    s.object(
      "Retrieval query parameters. Provide query, queryImage, or both.",
      {
        query: s.nonWhitespaceString("Text query for vector and keyword retrieval."),
        queryImage: s.nonEmptyString(
          "Base64 or data URI image (PNG, JPEG, WebP, or GIF, up to 8 MiB decoded) for multimodal visual retrieval.",
        ),
        knowledgeBaseId: s.nonEmptyString("Single target knowledge base ID."),
        knowledgeBaseIds: s.stringArray("List of target knowledge base IDs to search together."),
        knowledgeIds: s.stringArray(
          "Specific document IDs to search. Omit their parent knowledgeBaseIds when searching only those files.",
        ),
        tagIds: s.stringArray("Tag IDs to filter retrieval; requires exactly one target knowledge base."),
        vectorThreshold: s.number("Minimum vector similarity threshold."),
        keywordThreshold: s.number("Minimum keyword match threshold."),
        matchCount: s.positiveInteger("Maximum number of results to return (1 to 200).", { maximum: 200 }),
        disableKeywordsMatch: s.boolean("Set true to use vector recall only."),
        disableVectorMatch: s.boolean("Set true to use keyword recall only."),
        parentSlotAggregation: s.boolean("Aggregate child hits sharing a parent chunk into one top-k slot."),
        rerank: rerankOptionsSchema,
        resourceUrls: resourceUrlsSchema,
      },
      {
        allOf: [
          {
            anyOf: [
              { required: ["knowledgeBaseId"] },
              { required: ["knowledgeBaseIds"], properties: { knowledgeBaseIds: { minItems: 1 } } },
              { required: ["knowledgeIds"], properties: { knowledgeIds: { minItems: 1 } } },
            ],
          },
        ],
        optional: [
          "query",
          "queryImage",
          "knowledgeBaseId",
          "knowledgeBaseIds",
          "knowledgeIds",
          "tagIds",
          "vectorThreshold",
          "keywordThreshold",
          "matchCount",
          "disableKeywordsMatch",
          "disableVectorMatch",
          "parentSlotAggregation",
          "rerank",
          "resourceUrls",
        ],
      },
    ),
    ["query", "queryImage"],
  ),
  outputSchema: s.object(
    "Ranked search results and rerank diagnostics.",
    {
      results: s.array("Matched passages ordered by relevance.", searchResultSchema),
      rerank: s.unknownObject("Rerank diagnostics from meta.rerank when returned by WeKnora."),
    },
    { required: ["results"] },
  ),
});

const hybridSearch = defineProviderAction(service, {
  name: "hybrid_search",
  operationType: "read",
  description:
    "Run low-level hybrid (vector + keyword) recall on a WeKnora knowledge base, with optional precomputed query embedding and optional reranking.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_knowledge", "weknora.get_chunk"],
  inputSchema: s.requireAnyProperty(
    s.object(
      "Hybrid search parameters. Provide queryText or queryEmbedding.",
      {
        knowledgeBaseId: knowledgeBaseIdSchema,
        queryText: s.nonWhitespaceString(
          "Query text; omitting it requires queryEmbedding, disableKeywordsMatch=true, vector recall enabled, and rerank disabled.",
        ),
        queryEmbedding: s.array("Precomputed query embedding vector.", s.number("Embedding vector element."), {
          minItems: 1,
        }),
        vectorThreshold: s.number("Minimum vector similarity threshold."),
        keywordThreshold: s.number("Minimum keyword match threshold."),
        matchCount: s.positiveInteger("Maximum number of results to return (1 to 200).", { maximum: 200 }),
        disableKeywordsMatch: s.boolean("Disable keyword recall."),
        disableVectorMatch: s.boolean("Disable vector recall."),
        knowledgeBaseIds: s.stringArray(
          "Optional list of knowledge base IDs sharing the same embedding model (must include knowledgeBaseId).",
        ),
        knowledgeIds: s.stringArray("Restrict recall to specific knowledge IDs."),
        tagIds: s.stringArray("Filter recall by tag IDs (OR semantics)."),
        onlyRecommended: s.boolean("For FAQ knowledge bases, restrict to recommended entries."),
        skipContextEnrichment: s.boolean("Skip attaching parent or neighboring context chunks."),
        rerank: rerankOptionsSchema,
        resourceUrls: resourceUrlsSchema,
      },
      {
        optional: [
          "queryText",
          "queryEmbedding",
          "vectorThreshold",
          "keywordThreshold",
          "matchCount",
          "disableKeywordsMatch",
          "disableVectorMatch",
          "knowledgeBaseIds",
          "knowledgeIds",
          "tagIds",
          "onlyRecommended",
          "skipContextEnrichment",
          "rerank",
          "resourceUrls",
        ],
      },
    ),
    ["queryText", "queryEmbedding"],
  ),
  outputSchema: s.object(
    "Hybrid recall results and optional rerank diagnostics.",
    {
      results: s.array("Matched recall results.", searchResultSchema),
      rerank: s.unknownObject("Rerank diagnostics from meta.rerank when rerank was requested."),
    },
    { required: ["results"] },
  ),
});

const graphSearch = defineProviderAction(service, {
  name: "graph_search",
  operationType: "read",
  description:
    "Query a graph-enabled WeKnora knowledge base by entity name substring and return matched entities, one-hop relationships, and verified source chunks.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_knowledge", "weknora.get_chunk"],
  inputSchema: s.object(
    "Knowledge graph query parameters.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      query: s.nonWhitespaceString("Case-sensitive entity name substring (1 to 512 characters).", { maxLength: 512 }),
      maxNodes: s.nonNegativeInteger("Maximum entities to return (0 uses default 50, max 100).", { maximum: 100 }),
      maxRelations: s.nonNegativeInteger("Maximum relationships to return (0 uses default 100, max 200).", {
        maximum: 200,
      }),
      maxSourceChunks: s.nonNegativeInteger("Maximum deduplicated source chunks (0 uses default 20, max 50).", {
        maximum: 50,
      }),
    },
    { optional: ["maxNodes", "maxRelations", "maxSourceChunks"] },
  ),
  outputSchema: s.object("Verified knowledge graph subgraph.", {
    knowledgeBaseId: knowledgeBaseIdSchema,
    query: s.string("Normalized query string."),
    entities: s.array("Matched entities and one-hop neighbors.", s.unknownObject("A graph entity.")),
    relationships: s.array(
      "Directed relationships between returned entities.",
      s.unknownObject("A graph relationship."),
    ),
    sourceChunks: s.array(
      "Verified source chunks supporting the returned entities.",
      s.unknownObject("A source chunk."),
    ),
    meta: s.unknownObject("Truncation flags and effective limits."),
  }),
});

const listChunks = defineProviderAction(service, {
  name: "list_chunks",
  operationType: "read",
  description: "List indexed chunks belonging to a WeKnora knowledge document.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_chunk", "weknora.update_chunk"],
  inputSchema: s.object(
    "Parameters for listing chunks of a knowledge entry.",
    {
      knowledgeId: knowledgeIdSchema,
      page: pageSchema,
      pageSize: pageSizeSchema,
      chunkTypes: s.stringArray("Optional chunk types to filter by (for example text, image_ocr, image_caption)."),
    },
    { optional: ["page", "pageSize", "chunkTypes"] },
  ),
  outputSchema: s.object("Paginated document chunks.", {
    chunks: s.array("Chunks on the requested page.", chunkSchema),
    total: s.nonNegativeInteger("Total number of matching chunks."),
    page: s.positiveInteger("Current page number."),
    pageSize: s.positiveInteger("Number of items per page."),
  }),
});

const getChunk = defineProviderAction(service, {
  name: "get_chunk",
  operationType: "read",
  description: "Fetch a single WeKnora chunk by chunk ID.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.update_chunk", "weknora.get_knowledge"],
  inputSchema: s.requiredObject("Chunk lookup parameters.", {
    chunkId: chunkIdSchema,
  }),
  outputSchema: s.object("The requested chunk.", {
    chunk: chunkSchema,
  }),
});

const updateChunk = defineProviderAction(service, {
  name: "update_chunk",
  operationType: "write",
  description: "Edit a chunk's text content or enabled state with optional optimistic revision checking.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_chunk"],
  inputSchema: s.object(
    "Chunk update parameters. Provide content, isEnabled, or both.",
    {
      knowledgeId: knowledgeIdSchema,
      chunkId: chunkIdSchema,
      content: s.nonWhitespaceString("Replacement text content for the chunk."),
      isEnabled: s.boolean("Whether the chunk should be enabled for retrieval."),
      expectedRevision: s.nonNegativeInteger(
        "Expected content_revision for optimistic concurrency control; mismatches fail with HTTP 409.",
      ),
    },
    { optional: ["content", "isEnabled", "expectedRevision"] },
  ),
  outputSchema: s.object(
    "The updated chunk.",
    {
      chunk: chunkSchema,
      summaryStatus: s.string("Document summary refresh status when returned."),
      description: s.string("Updated document summary when returned."),
    },
    { required: ["chunk"] },
  ),
});

const deleteChunk = defineProviderAction(service, {
  name: "delete_chunk",
  operationType: "destructive",
  description: "Delete a single chunk from a WeKnora knowledge entry.",
  requiredScopes: [capabilityIngest],
  inputSchema: s.requiredObject("Parameters for deleting a chunk.", {
    knowledgeId: knowledgeIdSchema,
    chunkId: chunkIdSchema,
  }),
  outputSchema: s.object(
    "Deletion confirmation.",
    {
      deleted: s.literal(true, { description: "Always true when deletion succeeds." }),
      knowledgeId: knowledgeIdSchema,
      chunkId: chunkIdSchema,
      message: s.string("Optional status message returned by WeKnora."),
    },
    { required: ["deleted", "knowledgeId", "chunkId"] },
  ),
});

const listTags = defineProviderAction(service, {
  name: "list_tags",
  operationType: "read",
  description: "List classification tags defined in a WeKnora knowledge base.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.create_tag", "weknora.list_knowledge"],
  inputSchema: s.object(
    "Parameters for listing tags.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      page: pageSchema,
      pageSize: pageSizeSchema,
      keyword: s.nonEmptyString("Optional tag name search filter."),
    },
    { optional: ["page", "pageSize", "keyword"] },
  ),
  outputSchema: s.object(
    "Tags in the knowledge base.",
    {
      tags: s.array("Matching tags.", tagSchema),
      total: s.nullableInteger("Total tag count when returned by WeKnora."),
      page: s.nullableInteger("Current page number when returned by WeKnora."),
      pageSize: s.nullableInteger("Page size when returned by WeKnora."),
    },
    { required: ["tags"] },
  ),
});

const createTag = defineProviderAction(service, {
  name: "create_tag",
  operationType: "write",
  description: "Create a new tag in a WeKnora knowledge base.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.list_tags"],
  inputSchema: s.object(
    "Parameters for creating a tag.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      name: s.nonWhitespaceString("Unique tag name within the knowledge base."),
      color: s.nonEmptyString("Optional display color."),
      sortOrder: s.integer("Optional display sort order."),
    },
    { optional: ["color", "sortOrder"] },
  ),
  outputSchema: s.object("The created tag.", {
    tag: tagSchema,
  }),
});

const updateTag = defineProviderAction(service, {
  name: "update_tag",
  operationType: "write",
  description: "Update a tag's name, color, or sort order in a WeKnora knowledge base.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.list_tags"],
  inputSchema: s.object(
    "Tag fields to update. Provide at least one of name, color, or sortOrder.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      tagId: tagIdSchema,
      name: s.nonWhitespaceString("Updated tag name."),
      color: s.nonEmptyString("Updated tag color."),
      sortOrder: s.integer("Updated sort order."),
    },
    { optional: ["name", "color", "sortOrder"] },
  ),
  outputSchema: s.object("The updated tag.", {
    tag: tagSchema,
  }),
});

const deleteTag = defineProviderAction(service, {
  name: "delete_tag",
  operationType: "destructive",
  description: "Delete a tag from a WeKnora knowledge base.",
  requiredScopes: [capabilityIngest],
  inputSchema: s.object(
    "Parameters for deleting a tag.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      tagId: tagIdSchema,
      force: s.boolean("Set true to delete the tag together with documents or FAQ entries still referencing it."),
      contentOnly: s.boolean("Set true to delete tagged contents while keeping the tag itself."),
    },
    { optional: ["force", "contentOnly"] },
  ),
  outputSchema: s.object("Deletion confirmation.", {
    deleted: s.literal(true, { description: "Always true when deletion succeeds." }),
    knowledgeBaseId: knowledgeBaseIdSchema,
    tagId: tagIdSchema,
  }),
});

const listFaqEntries = defineProviderAction(service, {
  name: "list_faq_entries",
  operationType: "read",
  description: "List FAQ entries in a WeKnora FAQ knowledge base.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.create_faq_entry", "weknora.search_faq"],
  inputSchema: s.object(
    "Parameters for listing FAQ entries.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      page: pageSchema,
      pageSize: pageSizeSchema,
      tagIds: s.stringArray("Filter by tag UUIDs."),
      tagId: s.integer("Legacy single integer tag seq_id filter."),
      keyword: s.nonEmptyString("Keyword search filter."),
      searchField: s.stringEnum("Field to search when keyword is set.", [
        "standard_question",
        "similar_questions",
        "answers",
      ]),
      sortOrder: s.stringEnum("Sort order by update time.", ["asc", "desc"]),
      isEnabled: s.boolean("Filter by enabled state."),
    },
    { optional: ["page", "pageSize", "tagIds", "tagId", "keyword", "searchField", "sortOrder", "isEnabled"] },
  ),
  outputSchema: s.object(
    "Paginated FAQ entries.",
    {
      entries: s.array("FAQ entries on the requested page.", faqEntrySchema),
      total: s.nullableInteger("Total matching FAQ entries."),
      page: s.nullableInteger("Current page number."),
      pageSize: s.nullableInteger("Number of items per page."),
    },
    { required: ["entries"] },
  ),
});

const createFaqEntry = defineProviderAction(service, {
  name: "create_faq_entry",
  operationType: "write",
  description: "Create a single FAQ entry in a WeKnora FAQ knowledge base.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.list_faq_entries", "weknora.search_faq"],
  inputSchema: s.object(
    "Parameters for creating a FAQ entry.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      standardQuestion: s.nonWhitespaceString("The standard question."),
      similarQuestions: s.stringArray("Alternative phrasings of the question."),
      negativeQuestions: s.stringArray("Negative example questions that should not match."),
      answers: s.stringArray("Candidate answers for this question.", { minItems: 1 }),
      answerStrategy: s.stringEnum("How answers are returned when multiple exist.", ["all", "random"]),
      tagId: s.integer("Optional integer tag seq_id."),
      tagName: s.nonEmptyString("Optional tag name."),
      isEnabled: s.boolean("Whether the entry is enabled."),
      isRecommended: s.boolean("Whether the entry is marked as recommended."),
    },
    {
      optional: [
        "similarQuestions",
        "negativeQuestions",
        "answerStrategy",
        "tagId",
        "tagName",
        "isEnabled",
        "isRecommended",
      ],
    },
  ),
  outputSchema: s.object("The created FAQ entry.", {
    entry: faqEntrySchema,
  }),
});

const updateFaqEntry = defineProviderAction(service, {
  name: "update_faq_entry",
  operationType: "write",
  description:
    "Replace an existing FAQ entry. Send all content, question lists, answer strategy, and tag ID; empty lists and tagId 0 explicitly clear those fields.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.list_faq_entries"],
  inputSchema: s.object(
    "Parameters for updating a FAQ entry.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      entryId: s.positiveInteger("The integer FAQ entry seq_id."),
      standardQuestion: s.nonWhitespaceString("The updated standard question."),
      similarQuestions: s.stringArray("Updated alternative phrasings."),
      negativeQuestions: s.stringArray("Updated negative example questions."),
      answers: s.stringArray("Replacement candidate answers.", { minItems: 1 }),
      answerStrategy: s.stringEnum("How answers are returned when multiple exist.", ["all", "random"]),
      tagId: s.nonNegativeInteger("Replacement tag seq_id; 0 removes the tag."),
      isEnabled: s.boolean("Whether the entry is enabled."),
      isRecommended: s.boolean("Whether the entry is marked as recommended."),
    },
    {
      optional: ["isEnabled", "isRecommended"],
    },
  ),
  outputSchema: s.object("The updated FAQ entry.", {
    entry: faqEntrySchema,
  }),
});

const deleteFaqEntries = defineProviderAction(service, {
  name: "delete_faq_entries",
  operationType: "destructive",
  description: "Batch delete one or more FAQ entries from a WeKnora FAQ knowledge base.",
  requiredScopes: [capabilityIngest],
  inputSchema: s.requiredObject("Parameters for deleting FAQ entries.", {
    knowledgeBaseId: knowledgeBaseIdSchema,
    ids: s.array("Positive integer FAQ entry IDs to delete.", s.positiveInteger("A FAQ entry seq_id."), {
      minItems: 1,
    }),
  }),
  outputSchema: s.object("Deletion confirmation.", {
    deleted: s.literal(true, { description: "Always true when deletion succeeds." }),
    knowledgeBaseId: knowledgeBaseIdSchema,
    ids: s.array("Deleted FAQ entry IDs.", s.positiveInteger("A deleted FAQ entry seq_id.")),
  }),
});

const searchFaq = defineProviderAction(service, {
  name: "search_faq",
  operationType: "read",
  description: "Run semantic FAQ search against a WeKnora FAQ knowledge base.",
  requiredScopes: [capabilityRetrieve],
  inputSchema: s.object(
    "FAQ search parameters.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      queryText: s.nonWhitespaceString("Question or query text to match against FAQ entries."),
      vectorThreshold: s.number("Minimum vector similarity threshold (defaults to 0.7)."),
      matchCount: s.positiveInteger("Maximum number of matches to return (1 to 50).", { maximum: 50 }),
      firstPriorityTagIds: s.array("First-priority tag seq_ids.", s.integer("A tag seq_id.")),
      secondPriorityTagIds: s.array("Second-priority tag seq_ids.", s.integer("A tag seq_id.")),
      onlyRecommended: s.boolean("Restrict matches to recommended entries."),
    },
    {
      optional: ["vectorThreshold", "matchCount", "firstPriorityTagIds", "secondPriorityTagIds", "onlyRecommended"],
    },
  ),
  outputSchema: s.object("Matched FAQ entries with similarity scores.", {
    entries: s.array("Matched FAQ entries.", faqEntrySchema),
  }),
});

const listWikiPages = defineProviderAction(service, {
  name: "list_wiki_pages",
  operationType: "read",
  description: "List wiki pages inside a WeKnora wiki-enabled knowledge base.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_wiki_page", "weknora.create_wiki_page", "weknora.search_wiki"],
  inputSchema: s.object(
    "Filters for listing wiki pages.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      page: pageSchema,
      pageSize: pageSizeSchema,
      query: s.nonEmptyString("Full-text search filter."),
      pageType: s.nonEmptyString("Comma-separated page types (for example entity,concept)."),
      status: s.nonEmptyString("Page status filter (for example draft, published, archived)."),
      categoryPath: s.nonEmptyString("Slash-delimited category path filter."),
      folderId: s.string("Exact folder ID filter; empty string selects the root folder."),
      sortBy: s.stringEnum("Sort field.", [
        "title",
        "created_at",
        "updated_at",
        "page_type",
        "wiki_path",
        "sort_order",
        "depth",
      ]),
      sortOrder: s.stringEnum("Sort direction.", ["asc", "desc"]),
    },
    {
      optional: ["page", "pageSize", "query", "pageType", "status", "categoryPath", "folderId", "sortBy", "sortOrder"],
    },
  ),
  outputSchema: s.object(
    "Paginated wiki pages.",
    {
      pages: s.array("Wiki pages on the requested page.", wikiPageSchema),
      total: s.nullableInteger("Total number of matching wiki pages."),
      page: s.nullableInteger("Current page number."),
      pageSize: s.nullableInteger("Page size."),
    },
    { required: ["pages"] },
  ),
});

const getWikiPage = defineProviderAction(service, {
  name: "get_wiki_page",
  operationType: "read",
  description: "Fetch a single wiki page by slug from a WeKnora wiki-enabled knowledge base.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.update_wiki_page"],
  inputSchema: s.requiredObject("Wiki page lookup parameters.", {
    knowledgeBaseId: knowledgeBaseIdSchema,
    slug: wikiSlugSchema,
  }),
  outputSchema: s.object("The requested wiki page.", {
    page: wikiPageSchema,
  }),
});

const createWikiPage = defineProviderAction(service, {
  name: "create_wiki_page",
  operationType: "write",
  description: "Create a wiki page in a WeKnora wiki-enabled knowledge base.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_wiki_page", "weknora.update_wiki_page"],
  inputSchema: s.object(
    "Parameters for creating a wiki page.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      title: s.nonWhitespaceString("Wiki page title."),
      content: s.string("Markdown body of the wiki page."),
      slug: wikiSlugSchema,
      folderId: s.nonEmptyString("Optional target wiki folder ID."),
      pageType: s.nonEmptyString("Optional page type (for example summary, entity, concept, index)."),
    },
    { optional: ["content", "slug", "folderId", "pageType"] },
  ),
  outputSchema: s.object("The created wiki page.", {
    page: wikiPageSchema,
  }),
});

const updateWikiPage = defineProviderAction(service, {
  name: "update_wiki_page",
  operationType: "write",
  description:
    "Update an existing wiki page in a WeKnora wiki-enabled knowledge base (automatically snapshots a revision).",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_wiki_page", "weknora.move_wiki_page"],
  inputSchema: s.object(
    "Parameters for updating a wiki page. Provide at least one field besides knowledgeBaseId and slug.",
    {
      knowledgeBaseId: knowledgeBaseIdSchema,
      slug: wikiSlugSchema,
      title: s.nonWhitespaceString("Updated page title."),
      content: s.string("Updated Markdown body."),
      pageType: s.nonEmptyString("Updated page type."),
    },
    { optional: ["title", "content", "pageType"] },
  ),
  outputSchema: s.object("The updated wiki page.", {
    page: wikiPageSchema,
  }),
});

const moveWikiPage = defineProviderAction(service, {
  name: "move_wiki_page",
  operationType: "write",
  description: "Move a wiki page to a folder in the same knowledge base without changing its content.",
  requiredScopes: [capabilityIngest],
  followUpActions: ["weknora.get_wiki_page"],
  inputSchema: s.requiredObject("Wiki page move parameters.", {
    knowledgeBaseId: knowledgeBaseIdSchema,
    slug: wikiSlugSchema,
    folderId: s.string("Target folder ID; empty string moves the page to the root."),
  }),
  outputSchema: s.requiredObject("The moved wiki page.", { page: wikiPageSchema }),
});

const deleteWikiPage = defineProviderAction(service, {
  name: "delete_wiki_page",
  operationType: "destructive",
  description: "Delete a wiki page by slug from a WeKnora wiki-enabled knowledge base.",
  requiredScopes: [capabilityIngest],
  inputSchema: s.requiredObject("Parameters for deleting a wiki page.", {
    knowledgeBaseId: knowledgeBaseIdSchema,
    slug: wikiSlugSchema,
  }),
  outputSchema: s.object("Deletion confirmation.", {
    deleted: s.literal(true, { description: "Always true when deletion succeeds." }),
    knowledgeBaseId: knowledgeBaseIdSchema,
    slug: wikiSlugSchema,
  }),
});

const searchWiki = defineProviderAction(service, {
  name: "search_wiki",
  operationType: "read",
  description: "Search wiki pages across one or more WeKnora wiki-enabled knowledge bases.",
  requiredScopes: [capabilityRetrieve],
  followUpActions: ["weknora.get_wiki_page"],
  inputSchema: s.object(
    "Cross-KB wiki search parameters.",
    {
      query: s.nonWhitespaceString(
        "Search query (case-insensitive POSIX regex on PostgreSQL or literal substring on SQLite/Lite).",
      ),
      knowledgeBaseIds: s.stringArray("One to 32 target wiki-enabled knowledge base IDs.", {
        minItems: 1,
        maxItems: 32,
      }),
      limit: s.positiveInteger("Maximum number of hits to return (1 to 50).", { maximum: 50 }),
    },
    { optional: ["limit"] },
  ),
  outputSchema: s.object("Matched wiki search hits.", {
    hits: s.array("Wiki search hits with navigation metadata and match snippets.", wikiSearchHitSchema),
  }),
});

const listAgents = defineProviderAction(service, {
  name: "list_agents",
  operationType: "read",
  description: "List built-in and custom agents available in the connected WeKnora workspace.",
  requiredScopes: [capabilityReadAgents],
  followUpActions: ["weknora.ask_knowledge"],
  inputSchema: s.object("No parameters required.", {}),
  outputSchema: s.object("Agents available in the workspace.", {
    agents: s.array("Available WeKnora agents.", agentSchema),
  }),
});

const listSessions = defineProviderAction(service, {
  name: "list_sessions",
  operationType: "read",
  description: "List conversation sessions owned by the connected WeKnora principal.",
  requiredScopes: [capabilityChat],
  followUpActions: ["weknora.get_session", "weknora.load_session_messages", "weknora.ask_knowledge"],
  inputSchema: s.object(
    "Filters for listing chat sessions.",
    {
      page: pageSchema,
      pageSize: pageSizeSchema,
      keyword: s.nonEmptyString("Fuzzy title filter."),
      source: s.nonEmptyString("Optional source filter (for example web, api, embed, or im)."),
      agentId: s.nonEmptyString("Optional agent ID filter."),
    },
    { optional: ["page", "pageSize", "keyword", "source", "agentId"] },
  ),
  outputSchema: s.object(
    "Paginated chat sessions.",
    {
      sessions: s.array("Chat sessions on the requested page.", sessionSchema),
      total: s.nullableInteger("Total number of matching sessions."),
      page: s.nullableInteger("Current page number."),
      pageSize: s.nullableInteger("Page size."),
    },
    { required: ["sessions"] },
  ),
});

const createSession = defineProviderAction(service, {
  name: "create_session",
  operationType: "write",
  description: "Create a new conversation session in WeKnora for knowledge QA or agent chat.",
  requiredScopes: [capabilityChat],
  followUpActions: ["weknora.ask_knowledge", "weknora.load_session_messages"],
  inputSchema: s.object(
    "Optional metadata for the new session.",
    {
      title: s.string("Optional session title."),
      description: s.string("Optional session description."),
    },
    { optional: ["title", "description"] },
  ),
  outputSchema: s.object("The newly created session.", {
    session: sessionSchema,
  }),
});

const getSession = defineProviderAction(service, {
  name: "get_session",
  operationType: "read",
  description: "Fetch metadata for a single WeKnora conversation session.",
  requiredScopes: [capabilityChat],
  followUpActions: ["weknora.load_session_messages", "weknora.ask_knowledge"],
  inputSchema: s.requiredObject("Session lookup parameters.", {
    sessionId: sessionIdSchema,
  }),
  outputSchema: s.object("The requested session.", {
    session: sessionSchema,
  }),
});

const deleteSession = defineProviderAction(service, {
  name: "delete_session",
  operationType: "destructive",
  description: "Delete a WeKnora conversation session and its message history.",
  requiredScopes: [capabilityChat],
  inputSchema: s.requiredObject("Parameters for deleting a session.", {
    sessionId: sessionIdSchema,
  }),
  outputSchema: s.object(
    "Deletion confirmation.",
    {
      deleted: s.literal(true, { description: "Always true when deletion succeeds." }),
      sessionId: sessionIdSchema,
      message: s.string("Optional status message returned by WeKnora."),
    },
    { required: ["deleted", "sessionId"] },
  ),
});

const loadSessionMessages = defineProviderAction(service, {
  name: "load_session_messages",
  operationType: "read",
  description: "Load message history for a WeKnora conversation session with cursor pagination.",
  requiredScopes: [capabilityChat],
  inputSchema: s.object(
    "Parameters for loading session messages.",
    {
      sessionId: sessionIdSchema,
      limit: s.positiveInteger("Maximum number of messages to load (1 to 100).", { maximum: 100 }),
      beforeTime: s.dateTime("RFC 3339 cursor timestamp to load older messages before."),
      resourceUrls: resourceUrlsSchema,
    },
    { optional: ["limit", "beforeTime", "resourceUrls"] },
  ),
  outputSchema: s.object("Loaded messages for the session.", {
    messages: s.array("Conversation messages.", messageSchema),
  }),
});

const askKnowledge = defineProviderAction(service, {
  name: "ask_knowledge",
  operationType: "write",
  description:
    "Ask a question in a WeKnora session using knowledge QA (/knowledge-chat) or reasoning agent mode (/agent-chat), consuming the SSE stream and returning the complete answer with references.",
  requiredScopes: [capabilityChat],
  followUpActions: ["weknora.load_session_messages", "weknora.get_knowledge"],
  inputSchema: s.object(
    "Knowledge QA or agent chat request parameters.",
    {
      sessionId: sessionIdSchema,
      query: s.nonWhitespaceString("The user question to ask."),
      knowledgeBaseIds: s.stringArray("Knowledge base IDs to ground the answer in."),
      knowledgeIds: s.stringArray("Specific knowledge document IDs to ground the answer in."),
      tagIds: s.stringArray("Optional tag IDs to filter retrieval."),
      agentEnabled: s.boolean("Set true to run through WeKnora's autonomous reasoning agent (/agent-chat)."),
      agentId: s.nonEmptyString("Optional custom or built-in agent ID."),
      agentSourceTenantId: s.positiveInteger("Source workspace ID when targeting a shared agent."),
      webSearchEnabled: s.boolean("Enable web search when allowed by the selected agent."),
      summaryModelId: s.nonEmptyString("Optional model ID override for answer generation."),
      reasoningEffort: s.stringEnum("Optional per-turn reasoning effort level.", [
        "off",
        "auto",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ]),
      disableTitle: s.boolean("Disable automatic session title generation for this turn."),
      channel: s.nonEmptyString("Optional source channel identifier."),
      resourceUrls: resourceUrlsSchema,
    },
    {
      optional: [
        "knowledgeBaseIds",
        "knowledgeIds",
        "tagIds",
        "agentEnabled",
        "agentId",
        "agentSourceTenantId",
        "webSearchEnabled",
        "summaryModelId",
        "reasoningEffort",
        "disableTitle",
        "channel",
        "resourceUrls",
      ],
    },
  ),
  outputSchema: s.object(
    "Assembled answer, citations, and completion metadata from WeKnora's SSE stream.",
    {
      sessionId: sessionIdSchema,
      assistantMessageId: s.string("Assistant message ID when emitted by the stream."),
      answer: s.string("Complete assembled answer text."),
      thinking: s.string("Assembled reasoning trace when emitted by the model or agent."),
      references: s.array("Knowledge references cited during retrieval.", searchResultSchema),
      usage: s.unknownObject("Token usage metadata when emitted by the completion event."),
      finishReason: s.string("Model finish reason when emitted."),
      truncated: s.boolean("True when the answer hit the model output length limit."),
    },
    { required: ["sessionId", "answer", "references"] },
  ),
});

export const weknoraActions: readonly ActionDefinition[] = [
  listKnowledgeBases,
  getKnowledgeBase,
  createKnowledgeBase,
  updateKnowledgeBase,
  deleteKnowledgeBase,
  listKnowledge,
  getKnowledge,
  searchKnowledgeFiles,
  createKnowledgeFromManual,
  createKnowledgeFromUrl,
  uploadKnowledgeFile,
  updateKnowledge,
  updateManualKnowledge,
  reparseKnowledge,
  deleteKnowledge,
  searchKnowledge,
  hybridSearch,
  graphSearch,
  listChunks,
  getChunk,
  updateChunk,
  deleteChunk,
  listTags,
  createTag,
  updateTag,
  deleteTag,
  listFaqEntries,
  createFaqEntry,
  updateFaqEntry,
  deleteFaqEntries,
  searchFaq,
  listWikiPages,
  getWikiPage,
  createWikiPage,
  updateWikiPage,
  moveWikiPage,
  deleteWikiPage,
  searchWiki,
  listAgents,
  listSessions,
  createSession,
  getSession,
  deleteSession,
  loadSessionMessages,
  askKnowledge,
];
