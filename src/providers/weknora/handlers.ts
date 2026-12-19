import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { WeKnoraContext } from "./runtime.ts";

import {
  booleanString,
  compactObject,
  looseArray,
  objectArray,
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRawString,
  optionalRecord,
  optionalScalarString,
  optionalString,
  optionalStringArray,
  positiveInteger,
  requiredArray,
  requiredRawString,
  integer,
  requiredStringArray,
} from "../../core/cast.ts";
import { assertPublicHttpUrl } from "../../core/request.ts";
import { createStreamingMultipartBody, readTransitFileInput, withUploadSource } from "../provider-files.ts";
import {
  encodeNonDotPathSegment,
  providerFetch,
  providerInputError,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
} from "../provider-runtime.ts";
import { requestWeKnoraChatStream } from "./chat.ts";
import { requestWeKnoraJson } from "./runtime.ts";

const uploadRequestTimeoutMs = 60_000;

function encodeId(value: unknown, fieldName: string): string {
  return encodeNonDotPathSegment(requiredInputString(value, fieldName));
}

function encodeWikiSlugPath(rawSlug: unknown): string {
  const slug = requiredInputString(rawSlug, "slug").replace(/^\/+|\/+$/gu, "");
  if (!slug || slug.includes("\\")) {
    throw providerInputError("slug must be a non-empty wiki page path without backslashes.");
  }
  const segments = slug.split("/");
  if (segments.some((segment) => segment.length === 0)) {
    throw providerInputError("slug must not contain empty path segments.");
  }
  return segments.map((segment) => encodeNonDotPathSegment(segment)).join("/");
}

function unwrapDataRecord(payload: unknown, label: string): Record<string, unknown> {
  const envelope = requiredResponseRecord(payload, label);
  return requiredResponseRecord(envelope.data ?? envelope, `${label} data`);
}

function unwrapDataArray(payload: unknown, label: string): Array<Record<string, unknown>> {
  const envelope = requiredResponseRecord(payload, label);
  const data = envelope.data;
  if (data === null || data === undefined) {
    return [];
  }
  return objectArray(data, `${label} data`, providerResponseError);
}

interface WeKnoraPage {
  items: Array<Record<string, unknown>>;
  total: number | null;
  page: number | null;
  pageSize: number | null;
}

function unwrapPagedRecords(payload: unknown, label: string): WeKnoraPage {
  const envelope = requiredResponseRecord(payload, label);
  const nested = optionalRecord(envelope.data);
  const rawItems = nested ? (nested.data ?? nested.items ?? []) : (envelope.data ?? []);
  const items = rawItems === null ? [] : objectArray(rawItems, `${label} items`, providerResponseError);
  const total = optionalInteger(nested?.total) ?? optionalInteger(envelope.total) ?? null;
  const page = optionalInteger(nested?.page) ?? optionalInteger(envelope.page) ?? null;
  const pageSize = optionalInteger(nested?.page_size) ?? optionalInteger(envelope.page_size) ?? null;
  return { items, total, page, pageSize };
}

function formatRerankInput(value: unknown): Record<string, unknown> | undefined {
  const rerank = optionalRecord(value);
  if (!rerank) {
    return undefined;
  }
  return compactObject({
    enabled: optionalBoolean(rerank.enabled),
    model_id: optionalString(rerank.modelId),
    top_k: optionalInteger(rerank.topK),
    threshold: optionalNumber(rerank.threshold),
  });
}

function extractRerankMeta(envelope: Record<string, unknown>): Record<string, unknown> | undefined {
  return optionalRecord(optionalRecord(envelope.meta)?.rerank);
}

function deriveFilenameFromUrl(url: URL): string {
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  const last = segments.at(-1);
  if (!last) {
    return "document";
  }
  try {
    return decodeURIComponent(last) || "document";
  } catch {
    return last;
  }
}

export const weknoraActionHandlers: ProviderActionHandlers<"weknora", ProviderRuntimeHandler<WeKnoraContext>> = {
  async list_knowledge_bases(input, context) {
    const payload = await requestWeKnoraJson(context, "/knowledge-bases", {
      query: {
        agent_id: optionalString(input.agentId),
        agent_source_tenant_id: optionalScalarString(optionalInteger(input.agentSourceTenantId)),
        creator: optionalString(input.creator),
      },
    });
    const paged = unwrapPagedRecords(payload, "WeKnora knowledge bases");
    return compactObject({
      knowledgeBases: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async get_knowledge_base(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}`,
      { query: { agent_id: optionalString(input.agentId) } },
    );
    return { knowledgeBase: unwrapDataRecord(payload, "WeKnora knowledge base") };
  },

  async create_knowledge_base(input, context) {
    const payload = await requestWeKnoraJson(context, "/knowledge-bases", {
      method: "POST",
      body: compactObject({
        name: requiredInputString(input.name, "name"),
        description: optionalRawString(input.description),
        type: optionalString(input.type),
        embedding_model_id: optionalString(input.embeddingModelId),
        summary_model_id: optionalString(input.summaryModelId),
        vector_store_id: optionalString(input.vectorStoreId),
        chunking_config: optionalRecord(input.chunkingConfig),
        indexing_strategy: optionalRecord(input.indexingStrategy),
        vlm_config: optionalRecord(input.vlmConfig),
        image_processing_config: optionalRecord(input.imageProcessingConfig),
        faq_config: optionalRecord(input.faqConfig),
        wiki_config: optionalRecord(input.wikiConfig),
        extract_config: optionalRecord(input.extractConfig),
        auto_tag_config: optionalRecord(input.autoTagConfig),
        profile_config: optionalRecord(input.profileConfig),
      }),
    });
    return { knowledgeBase: unwrapDataRecord(payload, "WeKnora created knowledge base") };
  },

  async update_knowledge_base(input, context) {
    const knowledgeBaseId = encodeId(input.knowledgeBaseId, "knowledgeBaseId");
    const body = compactObject({
      name: optionalString(input.name),
      description: optionalRawString(input.description),
      embedding_model_id: optionalString(input.embeddingModelId),
      summary_model_id: optionalString(input.summaryModelId),
      storage_backend_id: optionalString(input.storageBackendId),
      chunking_config: optionalRecord(input.chunkingConfig),
      indexing_strategy: optionalRecord(input.indexingStrategy),
      vlm_config: optionalRecord(input.vlmConfig),
      image_processing_config: optionalRecord(input.imageProcessingConfig),
      faq_config: optionalRecord(input.faqConfig),
      wiki_config: optionalRecord(input.wikiConfig),
      auto_tag_config: optionalRecord(input.autoTagConfig),
      profile_config: optionalRecord(input.profileConfig),
      extract_config: optionalRecord(input.extractConfig),
      question_generation_config: optionalRecord(input.questionGenerationConfig),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one knowledge base field to update.");
    }
    const payload = await requestWeKnoraJson(context, `/knowledge-bases/${knowledgeBaseId}`, {
      method: "PATCH",
      body,
    });
    return { knowledgeBase: unwrapDataRecord(payload, "WeKnora updated knowledge base") };
  },

  async delete_knowledge_base(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const payload = optionalRecord(
      await requestWeKnoraJson(context, `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}`, {
        method: "DELETE",
      }),
    );
    return compactObject({
      deleted: true as const,
      knowledgeBaseId,
      message: optionalString(payload?.message),
    });
  },

  async list_knowledge(input, context) {
    const tagIds = optionalStringArray(input.tagIds);
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/knowledge`,
      {
        query: {
          page: optionalScalarString(optionalInteger(input.page)),
          page_size: optionalScalarString(optionalInteger(input.pageSize)),
          tag_ids: tagIds && tagIds.length > 0 ? tagIds.join(",") : undefined,
          keyword: optionalString(input.keyword),
          file_type: optionalString(input.fileType),
          parse_status: optionalString(input.parseStatus),
          source: optionalString(input.source),
          start_time: optionalString(input.startTime),
          end_time: optionalString(input.endTime),
          folder_path: optionalRawString(input.folderPath),
          folder_recursive: booleanString(input.folderRecursive),
          sort_by: optionalString(input.sortBy),
          sort_order: optionalString(input.sortOrder),
        },
      },
    );
    const paged = unwrapPagedRecords(payload, "WeKnora knowledge list");
    return {
      items: paged.items,
      total: paged.total ?? paged.items.length,
      page: paged.page ?? optionalInteger(input.page) ?? 1,
      pageSize: paged.pageSize ?? optionalInteger(input.pageSize) ?? 20,
    };
  },

  async get_knowledge(input, context) {
    const payload = await requestWeKnoraJson(context, `/knowledge/${encodeId(input.knowledgeId, "knowledgeId")}`);
    return { knowledge: unwrapDataRecord(payload, "WeKnora knowledge") };
  },

  async search_knowledge_files(input, context) {
    const keyword = optionalString(input.keyword);
    const recent = optionalBoolean(input.recent);
    if (!keyword && recent !== true) {
      throw providerInputError("Provide keyword or set recent=true to search knowledge files.");
    }
    const fileTypes = optionalStringArray(input.fileTypes);
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(context, "/knowledge/search", {
        query: {
          keyword,
          recent: booleanString(recent),
          file_types: fileTypes && fileTypes.length > 0 ? fileTypes.join(",") : undefined,
          offset: optionalScalarString(optionalInteger(input.offset)),
          limit: optionalScalarString(optionalInteger(input.limit)),
          agent_id: optionalString(input.agentId),
          agent_source_tenant_id: optionalScalarString(optionalInteger(input.agentSourceTenantId)),
        },
      }),
      "WeKnora file search",
    );
    const items = unwrapDataArray(payload, "WeKnora file search");
    return {
      items,
      total: optionalInteger(payload.total) ?? items.length,
      hasMore: optionalBoolean(payload.has_more) ?? false,
    };
  },

  async create_knowledge_from_manual(input, context) {
    requiredInputString(input.content, "content");
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/knowledge/manual`,
      {
        method: "POST",
        body: compactObject({
          title: requiredInputString(input.title, "title"),
          content: input.content,
          status: optionalString(input.status) ?? "publish",
          tag_ids: optionalStringArray(input.tagIds),
          channel: optionalString(input.channel),
          process_config: optionalRecord(input.processConfig),
        }),
      },
    );
    return { knowledge: unwrapDataRecord(payload, "WeKnora manual knowledge") };
  },

  async create_knowledge_from_url(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/knowledge/url`,
      {
        method: "POST",
        body: compactObject({
          url: requiredInputString(input.url, "url"),
          title: optionalString(input.title),
          file_name: optionalString(input.fileName),
          file_type: optionalString(input.fileType),
          enable_multimodel: optionalBoolean(input.enableMultimodel),
          tag_ids: optionalStringArray(input.tagIds),
          channel: optionalString(input.channel),
          process_config: optionalRecord(input.processConfig),
        }),
      },
    );
    return { knowledge: unwrapDataRecord(payload, "WeKnora URL knowledge") };
  },

  async upload_knowledge_file(input, context) {
    const knowledgeBaseId = encodeId(input.knowledgeBaseId, "knowledgeBaseId");
    const hasFile = input.file !== undefined;
    const hasFileUrl = input.fileUrl !== undefined;
    if (hasFile === hasFileUrl) {
      throw providerInputError("Provide exactly one of file or fileUrl.");
    }

    const customFileName = optionalString(input.fileName);

    const fields: Array<{ name: string; value: string }> = [];
    if (customFileName) {
      fields.push({ name: "fileName", value: customFileName });
    }
    const metadata = optionalRecord(input.metadata);
    if (metadata) {
      fields.push({ name: "metadata", value: JSON.stringify(metadata) });
    }
    const enableMultimodel = booleanString(input.enableMultimodel);
    if (enableMultimodel !== undefined) {
      fields.push({ name: "enable_multimodel", value: enableMultimodel });
    }
    const tagIds = optionalStringArray(input.tagIds);
    if (tagIds && tagIds.length > 0) {
      fields.push({ name: "tag_ids", value: tagIds.join(",") });
    }
    const channel = optionalString(input.channel);
    if (channel) {
      fields.push({ name: "channel", value: channel });
    }
    const processConfig = optionalRecord(input.processConfig);
    if (processConfig) {
      fields.push({ name: "process_config", value: JSON.stringify(processConfig) });
    }

    let payload: unknown;
    if (hasFile) {
      const stored = await readTransitFileInput(input.file, context);
      const formData = new FormData();
      formData.set("file", stored.file, stored.name);
      for (const field of fields) {
        formData.set(field.name, field.value);
      }
      payload = await requestWeKnoraJson(context, `/knowledge-bases/${knowledgeBaseId}/knowledge/file`, {
        method: "POST",
        body: formData,
        timeoutMs: uploadRequestTimeoutMs,
      });
    } else {
      // Keep content downloads separate from the private-aware instance fetcher.
      const sourceUrl = assertPublicHttpUrl(requiredInputString(input.fileUrl, "fileUrl"), {
        fieldName: "fileUrl",
        createError: providerInputError,
      });
      const baseName = customFileName?.split("/").filter(Boolean).at(-1) ?? deriveFilenameFromUrl(sourceUrl);
      payload = await withUploadSource(
        { url: sourceUrl.toString(), fieldName: "fileUrl" },
        { ...context, fetcher: providerFetch },
        (source) =>
          requestWeKnoraJson(context, `/knowledge-bases/${knowledgeBaseId}/knowledge/file`, {
            method: "POST",
            multipart: createStreamingMultipartBody(
              {
                name: "file",
                fileName: baseName,
                contentType: source.contentType ?? "application/octet-stream",
                body: source.body,
                openBody: source.openBody,
                size: source.size,
              },
              fields,
            ),
            timeoutMs: uploadRequestTimeoutMs,
          }),
      );
    }
    return { knowledge: unwrapDataRecord(payload, "WeKnora uploaded knowledge") };
  },

  async update_knowledge(input, context) {
    const knowledgeId = encodeId(input.knowledgeId, "knowledgeId");
    const body = compactObject({
      title: optionalString(input.title),
      description: optionalRawString(input.description),
      custom_metadata: optionalRecord(input.customMetadata),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one knowledge field to update.");
    }
    const payload = await requestWeKnoraJson(context, `/knowledge/${knowledgeId}`, {
      method: "PUT",
      body,
    });
    return { knowledge: unwrapDataRecord(payload, "WeKnora updated knowledge") };
  },

  async update_manual_knowledge(input, context) {
    requiredInputString(input.content, "content");
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge/manual/${encodeId(input.knowledgeId, "knowledgeId")}`,
      {
        method: "PUT",
        body: compactObject({
          title: optionalString(input.title),
          content: input.content,
          status: requiredInputString(input.status, "status"),
        }),
      },
    );
    return { knowledge: unwrapDataRecord(payload, "WeKnora updated manual knowledge") };
  },

  async reparse_knowledge(input, context) {
    const processConfig = optionalRecord(input.processConfig);
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(context, `/knowledge/${encodeId(input.knowledgeId, "knowledgeId")}/reparse`, {
        method: "POST",
        body: processConfig ? { process_config: processConfig } : undefined,
      }),
      "WeKnora reparse knowledge",
    );
    return compactObject({
      knowledge: unwrapDataRecord(payload, "WeKnora reparse knowledge"),
      message: optionalString(payload.message),
    });
  },

  async delete_knowledge(input, context) {
    const knowledgeId = requiredInputString(input.knowledgeId, "knowledgeId");
    const payload = optionalRecord(
      await requestWeKnoraJson(context, `/knowledge/${encodeNonDotPathSegment(knowledgeId)}`, {
        method: "DELETE",
      }),
    );
    const data = optionalRecord(payload?.data);
    return compactObject({
      deleted: true as const,
      knowledgeId,
      taskId: optionalString(data?.task_id),
      message: optionalString(payload?.message),
    });
  },

  async search_knowledge(input, context) {
    const query = optionalString(input.query);
    const queryImage = optionalString(input.queryImage);
    if (!query && !queryImage) {
      throw providerInputError("Provide query, queryImage, or both.");
    }
    const knowledgeBaseId = optionalString(input.knowledgeBaseId);
    const knowledgeBaseIds = optionalStringArray(input.knowledgeBaseIds);
    const knowledgeIds = optionalStringArray(input.knowledgeIds);
    const tagIds = optionalStringArray(input.tagIds);
    const targetBases = new Set(knowledgeBaseIds);
    if (knowledgeBaseId) targetBases.add(knowledgeBaseId);
    if (!targetBases.size && !knowledgeIds?.length) {
      throw providerInputError("Provide knowledgeBaseId, non-empty knowledgeBaseIds, or non-empty knowledgeIds.");
    }
    if (tagIds?.length && targetBases.size !== 1) {
      throw providerInputError("tagIds requires exactly one target knowledge base.");
    }
    const envelope = requiredResponseRecord(
      await requestWeKnoraJson(context, "/knowledge-search", {
        method: "POST",
        query: { resource_urls: optionalString(input.resourceUrls) },
        body: compactObject({
          query,
          query_image: queryImage,
          knowledge_base_id: knowledgeBaseId,
          knowledge_base_ids: knowledgeBaseIds,
          knowledge_ids: knowledgeIds,
          tag_ids: tagIds,
          vector_threshold: optionalNumber(input.vectorThreshold),
          keyword_threshold: optionalNumber(input.keywordThreshold),
          match_count: optionalInteger(input.matchCount),
          disable_keywords_match: optionalBoolean(input.disableKeywordsMatch),
          disable_vector_match: optionalBoolean(input.disableVectorMatch),
          parent_slot_aggregation: optionalBoolean(input.parentSlotAggregation),
          rerank: formatRerankInput(input.rerank),
        }),
      }),
      "WeKnora knowledge search",
    );
    return compactObject({
      results: unwrapDataArray(envelope, "WeKnora knowledge search"),
      rerank: extractRerankMeta(envelope),
    });
  },

  async hybrid_search(input, context) {
    const queryText = optionalString(input.queryText);
    const queryEmbedding = Array.isArray(input.queryEmbedding) ? input.queryEmbedding : undefined;
    if (!queryText && (!queryEmbedding || queryEmbedding.length === 0)) {
      throw providerInputError("Provide queryText or a non-empty queryEmbedding.");
    }
    const rerank = formatRerankInput(input.rerank);
    if (
      !queryText &&
      (input.disableKeywordsMatch !== true || input.disableVectorMatch === true || (rerank && rerank.enabled !== false))
    ) {
      throw providerInputError(
        "Embedding-only search requires disableKeywordsMatch=true, vector recall enabled, and rerank disabled.",
      );
    }
    const envelope = requiredResponseRecord(
      await requestWeKnoraJson(
        context,
        `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/hybrid-search`,
        {
          method: "POST",
          query: { resource_urls: optionalString(input.resourceUrls) },
          body: compactObject({
            query_text: queryText,
            query_embedding: queryEmbedding,
            vector_threshold: optionalNumber(input.vectorThreshold),
            keyword_threshold: optionalNumber(input.keywordThreshold),
            match_count: optionalInteger(input.matchCount),
            disable_keywords_match: optionalBoolean(input.disableKeywordsMatch),
            disable_vector_match: optionalBoolean(input.disableVectorMatch),
            knowledge_base_ids: optionalStringArray(input.knowledgeBaseIds),
            knowledge_ids: optionalStringArray(input.knowledgeIds),
            tag_ids: optionalStringArray(input.tagIds),
            only_recommended: optionalBoolean(input.onlyRecommended),
            skip_context_enrichment: optionalBoolean(input.skipContextEnrichment),
            rerank,
          }),
        },
      ),
      "WeKnora hybrid search",
    );
    return compactObject({
      results: unwrapDataArray(envelope, "WeKnora hybrid search"),
      rerank: extractRerankMeta(envelope),
    });
  },

  async graph_search(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const query = requiredInputString(input.query, "query");
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}/graph-search`,
      {
        method: "POST",
        body: compactObject({
          query,
          max_nodes: optionalInteger(input.maxNodes),
          max_relations: optionalInteger(input.maxRelations),
          max_source_chunks: optionalInteger(input.maxSourceChunks),
        }),
      },
    );
    const data = unwrapDataRecord(payload, "WeKnora graph search");
    return {
      knowledgeBaseId: optionalString(data.knowledge_base_id) ?? knowledgeBaseId,
      query: optionalString(data.query) ?? query,
      entities: objectArray(looseArray(data.entities), "WeKnora graph entities", providerResponseError),
      relationships: objectArray(looseArray(data.relationships), "WeKnora graph relationships", providerResponseError),
      sourceChunks: objectArray(looseArray(data.source_chunks), "WeKnora graph source chunks", providerResponseError),
      meta: optionalRecord(data.meta) ?? {},
    };
  },

  async list_chunks(input, context) {
    const chunkTypes = optionalStringArray(input.chunkTypes);
    const payload = await requestWeKnoraJson(context, `/chunks/${encodeId(input.knowledgeId, "knowledgeId")}`, {
      query: {
        page: optionalScalarString(optionalInteger(input.page)),
        page_size: optionalScalarString(optionalInteger(input.pageSize)),
        chunk_type: chunkTypes && chunkTypes.length > 0 ? chunkTypes : undefined,
      },
    });
    const paged = unwrapPagedRecords(payload, "WeKnora chunks");
    return {
      chunks: paged.items,
      total: paged.total ?? paged.items.length,
      page: paged.page ?? optionalInteger(input.page) ?? 1,
      pageSize: paged.pageSize ?? optionalInteger(input.pageSize) ?? 10,
    };
  },

  async get_chunk(input, context) {
    const payload = await requestWeKnoraJson(context, `/chunks/by-id/${encodeId(input.chunkId, "chunkId")}`);
    return { chunk: unwrapDataRecord(payload, "WeKnora chunk") };
  },

  async update_chunk(input, context) {
    const body = compactObject({
      content: optionalString(input.content),
      is_enabled: optionalBoolean(input.isEnabled),
      expected_revision: optionalInteger(input.expectedRevision),
    });
    if (body.content === undefined && body.is_enabled === undefined) {
      throw providerInputError("Provide content, isEnabled, or both to update a chunk.");
    }
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(
        context,
        `/chunks/${encodeId(input.knowledgeId, "knowledgeId")}/${encodeId(input.chunkId, "chunkId")}`,
        { method: "PUT", body },
      ),
      "WeKnora updated chunk",
    );
    return compactObject({
      chunk: unwrapDataRecord(payload, "WeKnora updated chunk"),
      summaryStatus: optionalString(payload.summary_status),
      description: optionalRawString(payload.description),
    });
  },

  async delete_chunk(input, context) {
    const knowledgeId = requiredInputString(input.knowledgeId, "knowledgeId");
    const chunkId = requiredInputString(input.chunkId, "chunkId");
    const payload = optionalRecord(
      await requestWeKnoraJson(
        context,
        `/chunks/${encodeNonDotPathSegment(knowledgeId)}/${encodeNonDotPathSegment(chunkId)}`,
        { method: "DELETE" },
      ),
    );
    return compactObject({
      deleted: true as const,
      knowledgeId,
      chunkId,
      message: optionalString(payload?.message),
    });
  },

  async list_tags(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/tags`,
      {
        query: {
          page: optionalScalarString(optionalInteger(input.page)),
          page_size: optionalScalarString(optionalInteger(input.pageSize)),
          keyword: optionalString(input.keyword),
        },
      },
    );
    const paged = unwrapPagedRecords(payload, "WeKnora tags");
    return compactObject({
      tags: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async create_tag(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/tags`,
      {
        method: "POST",
        body: compactObject({
          name: requiredInputString(input.name, "name"),
          color: optionalString(input.color),
          sort_order: optionalInteger(input.sortOrder),
        }),
      },
    );
    return { tag: unwrapDataRecord(payload, "WeKnora created tag") };
  },

  async update_tag(input, context) {
    const body = compactObject({
      name: optionalString(input.name),
      color: optionalString(input.color),
      sort_order: optionalInteger(input.sortOrder),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one of name, color, or sortOrder.");
    }
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/tags/${encodeId(input.tagId, "tagId")}`,
      { method: "PUT", body },
    );
    return { tag: unwrapDataRecord(payload, "WeKnora updated tag") };
  },

  async delete_tag(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const tagId = requiredInputString(input.tagId, "tagId");
    await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}/tags/${encodeNonDotPathSegment(tagId)}`,
      {
        method: "DELETE",
        query: {
          force: booleanString(input.force),
          content_only: booleanString(input.contentOnly),
        },
      },
    );
    return { deleted: true as const, knowledgeBaseId, tagId };
  },

  async list_faq_entries(input, context) {
    const tagIds = optionalStringArray(input.tagIds);
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/entries`,
      {
        query: {
          page: optionalScalarString(optionalInteger(input.page)),
          page_size: optionalScalarString(optionalInteger(input.pageSize)),
          tag_ids: tagIds && tagIds.length > 0 ? tagIds.join(",") : undefined,
          tag_id: optionalScalarString(optionalInteger(input.tagId)),
          keyword: optionalString(input.keyword),
          search_field: optionalString(input.searchField),
          sort_order: optionalString(input.sortOrder),
          is_enabled: booleanString(input.isEnabled),
        },
      },
    );
    const paged = unwrapPagedRecords(payload, "WeKnora FAQ entries");
    return compactObject({
      entries: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async create_faq_entry(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/entry`,
      {
        method: "POST",
        body: compactObject({
          standard_question: requiredInputString(input.standardQuestion, "standardQuestion"),
          similar_questions: optionalStringArray(input.similarQuestions),
          negative_questions: optionalStringArray(input.negativeQuestions),
          answers: optionalStringArray(input.answers),
          answer_strategy: optionalString(input.answerStrategy),
          tag_id: optionalInteger(input.tagId),
          tag_name: optionalString(input.tagName),
          is_enabled: optionalBoolean(input.isEnabled),
          is_recommended: optionalBoolean(input.isRecommended),
        }),
      },
    );
    return { entry: unwrapDataRecord(payload, "WeKnora created FAQ entry") };
  },

  async update_faq_entry(input, context) {
    const entryId = positiveInteger(input.entryId, "entryId", providerInputError);
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/entries/${entryId}`,
      {
        method: "PUT",
        body: compactObject({
          standard_question: requiredInputString(input.standardQuestion, "standardQuestion"),
          similar_questions: requiredStringArray(input.similarQuestions, "similarQuestions", providerInputError),
          negative_questions: requiredStringArray(input.negativeQuestions, "negativeQuestions", providerInputError),
          answers: requiredStringArray(input.answers, "answers", providerInputError),
          answer_strategy: requiredInputString(input.answerStrategy, "answerStrategy"),
          tag_id: integer(input.tagId, "tagId", providerInputError),
          is_enabled: optionalBoolean(input.isEnabled),
          is_recommended: optionalBoolean(input.isRecommended),
        }),
      },
    );
    return { entry: unwrapDataRecord(payload, "WeKnora updated FAQ entry") };
  },

  async delete_faq_entries(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const ids = requiredArray(input.ids, "ids", providerInputError).map((item) =>
      positiveInteger(item, "ids", providerInputError),
    );
    if (ids.length === 0) {
      throw providerInputError("ids must contain at least one FAQ entry ID.");
    }
    await requestWeKnoraJson(context, `/knowledge-bases/${encodeNonDotPathSegment(knowledgeBaseId)}/faq/entries`, {
      method: "DELETE",
      body: { ids },
    });
    return { deleted: true as const, knowledgeBaseId, ids };
  },

  async search_faq(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledge-bases/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/faq/search`,
      {
        method: "POST",
        body: compactObject({
          query_text: requiredInputString(input.queryText, "queryText"),
          vector_threshold: optionalNumber(input.vectorThreshold),
          match_count: optionalInteger(input.matchCount),
          first_priority_tag_ids: Array.isArray(input.firstPriorityTagIds) ? input.firstPriorityTagIds : undefined,
          second_priority_tag_ids: Array.isArray(input.secondPriorityTagIds) ? input.secondPriorityTagIds : undefined,
          only_recommended: optionalBoolean(input.onlyRecommended),
        }),
      },
    );
    return { entries: unwrapDataArray(payload, "WeKnora FAQ search") };
  },

  async list_wiki_pages(input, context) {
    const payload = requiredResponseRecord(
      await requestWeKnoraJson(
        context,
        `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages`,
        {
          query: {
            page: optionalScalarString(optionalInteger(input.page)),
            page_size: optionalScalarString(optionalInteger(input.pageSize)),
            query: optionalString(input.query),
            page_type: optionalString(input.pageType),
            status: optionalString(input.status),
            category_path: optionalString(input.categoryPath),
            folder_id: optionalRawString(input.folderId),
            sort_by: optionalString(input.sortBy),
            sort_order: optionalString(input.sortOrder),
          },
        },
      ),
      "WeKnora wiki pages",
    );
    const data = optionalRecord(payload.data) ?? payload;
    return compactObject({
      pages: objectArray(looseArray(data.pages ?? data.data), "WeKnora wiki pages", providerResponseError),
      total: optionalInteger(data.total) ?? null,
      page: optionalInteger(data.page) ?? null,
      pageSize: optionalInteger(data.page_size) ?? null,
    });
  },

  async get_wiki_page(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages/${encodeWikiSlugPath(input.slug)}`,
    );
    return { page: unwrapDataRecord(payload, "WeKnora wiki page") };
  },

  async create_wiki_page(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages`,
      {
        method: "POST",
        body: compactObject({
          title: requiredInputString(input.title, "title"),
          content: optionalRawString(input.content),
          slug: optionalString(input.slug),
          folder_id: optionalString(input.folderId),
          page_type: optionalString(input.pageType),
        }),
      },
    );
    return { page: unwrapDataRecord(payload, "WeKnora created wiki page") };
  },

  async update_wiki_page(input, context) {
    const body = compactObject({
      title: optionalString(input.title),
      content: optionalRawString(input.content),
      page_type: optionalString(input.pageType),
    });
    if (Object.keys(body).length === 0) {
      throw providerInputError("Provide at least one wiki page field to update.");
    }
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/pages/${encodeWikiSlugPath(input.slug)}`,
      { method: "PUT", body },
    );
    return { page: unwrapDataRecord(payload, "WeKnora updated wiki page") };
  },

  async move_wiki_page(input, context) {
    const payload = await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeId(input.knowledgeBaseId, "knowledgeBaseId")}/wiki/move-page`,
      {
        method: "PUT",
        body: {
          slug: requiredInputString(input.slug, "slug"),
          folder_id: requiredRawString(input.folderId, "folderId", providerInputError),
        },
      },
    );
    return { page: unwrapDataRecord(payload, "WeKnora moved wiki page") };
  },

  async delete_wiki_page(input, context) {
    const knowledgeBaseId = requiredInputString(input.knowledgeBaseId, "knowledgeBaseId");
    const slug = requiredInputString(input.slug, "slug");
    await requestWeKnoraJson(
      context,
      `/knowledgebase/${encodeNonDotPathSegment(knowledgeBaseId)}/wiki/pages/${encodeWikiSlugPath(slug)}`,
      { method: "DELETE" },
    );
    return { deleted: true as const, knowledgeBaseId, slug };
  },

  async search_wiki(input, context) {
    const knowledgeBaseIds = requiredStringArray(input.knowledgeBaseIds, "knowledgeBaseIds", providerInputError);
    if (knowledgeBaseIds.length === 0) {
      throw providerInputError("knowledgeBaseIds must contain at least one knowledge base ID.");
    }
    const payload = await requestWeKnoraJson(context, "/wiki-search", {
      method: "POST",
      body: compactObject({
        query: requiredInputString(input.query, "query"),
        knowledge_base_ids: knowledgeBaseIds,
        limit: optionalInteger(input.limit),
      }),
    });
    return { hits: unwrapDataArray(payload, "WeKnora wiki search") };
  },

  async list_agents(_input, context) {
    const payload = await requestWeKnoraJson(context, "/agents");
    return { agents: unwrapDataArray(payload, "WeKnora agents") };
  },

  async list_sessions(input, context) {
    const payload = await requestWeKnoraJson(context, "/sessions", {
      query: {
        page: optionalScalarString(optionalInteger(input.page)),
        page_size: optionalScalarString(optionalInteger(input.pageSize)),
        keyword: optionalString(input.keyword),
        source: optionalString(input.source),
        agent_id: optionalString(input.agentId),
      },
    });
    const paged = unwrapPagedRecords(payload, "WeKnora sessions");
    return compactObject({
      sessions: paged.items,
      total: paged.total,
      page: paged.page,
      pageSize: paged.pageSize,
    });
  },

  async create_session(input, context) {
    const payload = await requestWeKnoraJson(context, "/sessions", {
      method: "POST",
      body: compactObject({
        title: optionalRawString(input.title),
        description: optionalRawString(input.description),
      }),
    });
    return { session: unwrapDataRecord(payload, "WeKnora created session") };
  },

  async get_session(input, context) {
    const payload = await requestWeKnoraJson(context, `/sessions/${encodeId(input.sessionId, "sessionId")}`);
    return { session: unwrapDataRecord(payload, "WeKnora session") };
  },

  async delete_session(input, context) {
    const sessionId = requiredInputString(input.sessionId, "sessionId");
    const payload = optionalRecord(
      await requestWeKnoraJson(context, `/sessions/${encodeNonDotPathSegment(sessionId)}`, {
        method: "DELETE",
      }),
    );
    return compactObject({
      deleted: true as const,
      sessionId,
      message: optionalString(payload?.message),
    });
  },

  async load_session_messages(input, context) {
    const payload = await requestWeKnoraJson(context, `/messages/${encodeId(input.sessionId, "sessionId")}/load`, {
      query: {
        limit: optionalScalarString(optionalInteger(input.limit)),
        before_time: optionalString(input.beforeTime),
        resource_urls: optionalString(input.resourceUrls),
      },
    });
    return { messages: unwrapDataArray(payload, "WeKnora session messages") };
  },

  async ask_knowledge(input, context) {
    const sessionId = requiredInputString(input.sessionId, "sessionId");
    const agentEnabled = optionalBoolean(input.agentEnabled) === true;
    const pathPrefix = agentEnabled ? "/agent-chat" : "/knowledge-chat";
    const body = compactObject({
      query: requiredInputString(input.query, "query"),
      knowledge_base_ids: optionalStringArray(input.knowledgeBaseIds),
      knowledge_ids: optionalStringArray(input.knowledgeIds),
      tag_ids: optionalStringArray(input.tagIds),
      agent_enabled: optionalBoolean(input.agentEnabled),
      agent_id: optionalString(input.agentId),
      agent_source_tenant_id: optionalInteger(input.agentSourceTenantId),
      web_search_enabled: optionalBoolean(input.webSearchEnabled),
      summary_model_id: optionalString(input.summaryModelId),
      reasoning_effort: optionalString(input.reasoningEffort),
      disable_title: optionalBoolean(input.disableTitle),
      channel: optionalString(input.channel),
    });
    return requestWeKnoraChatStream(
      context,
      `${pathPrefix}/${encodeNonDotPathSegment(sessionId)}`,
      sessionId,
      body,
      optionalString(input.resourceUrls),
    );
  },
};
