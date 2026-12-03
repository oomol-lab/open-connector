import type { Schema } from "@cfworker/json-schema";

import { Validator } from "@cfworker/json-schema";
import { expect, it, vi } from "vitest";
import { weknoraActions } from "./actions.ts";
import { weknoraActionHandlers } from "./handlers.ts";
import { createWeKnoraContext } from "./runtime.ts";

function accepts(name: string, input: unknown): boolean {
  const action = weknoraActions.find((action) => action.name === name)!;
  return new Validator(action.inputSchema as Schema, "2020-12", false).validate(input).valid;
}

it("requires an explicit publication state and preserves Markdown whitespace", async () => {
  const content = "    echo hello\n\nLine break  \n";
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    expect(JSON.parse(String(init?.body))).toMatchObject({ content, status: "publish" });
    return Response.json({ data: { id: "k-1" } });
  });
  const context = createWeKnoraContext({ baseUrl: "https://weknora.example.com" }, "key", fetcher);
  await weknoraActionHandlers.create_knowledge_from_manual(
    { knowledgeBaseId: "kb-1", title: "Code", content },
    context,
  );
  await weknoraActionHandlers.update_manual_knowledge({ knowledgeId: "k-1", content, status: "publish" }, context);
  const missingStatus = { knowledgeId: "k-1", content };
  expect(accepts("update_manual_knowledge", missingStatus)).toBe(false);
  await expect(weknoraActionHandlers.update_manual_knowledge(missingStatus, context)).rejects.toMatchObject({
    status: 400,
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("requires the complete FAQ replacement while preserving optional flags", async () => {
  const replacement = {
    knowledgeBaseId: "kb-1",
    entryId: 1,
    standardQuestion: "Question",
    answers: ["Answer"],
    similarQuestions: [],
    negativeQuestions: [],
    answerStrategy: "all",
    tagId: 0,
  };
  expect(accepts("update_faq_entry", replacement)).toBe(true);
  for (const field of ["answers", "similarQuestions", "negativeQuestions", "answerStrategy", "tagId"]) {
    const incomplete: Record<string, unknown> = { ...replacement };
    delete incomplete[field];
    expect(accepts("update_faq_entry", incomplete), field).toBe(false);
  }
  expect(accepts("update_faq_entry", { ...replacement, answers: [] })).toBe(false);
  expect(accepts("create_faq_entry", { knowledgeBaseId: "kb-1", standardQuestion: "Question" })).toBe(false);
  const context = createWeKnoraContext({ baseUrl: "https://weknora.example.com" }, "key", async (_url, init) => {
    expect(JSON.parse(String(init?.body))).toEqual({
      standard_question: "Question",
      answers: ["Answer"],
      similar_questions: [],
      negative_questions: [],
      answer_strategy: "all",
      tag_id: 0,
    });
    return Response.json({ data: {} });
  });
  await weknoraActionHandlers.update_faq_entry(replacement, context);
});

it("moves wiki pages through the move endpoint, including moves to the root", async () => {
  const context = createWeKnoraContext({ baseUrl: "https://weknora.example.com" }, "key", async (url, init) => {
    expect(String(url)).toBe("https://weknora.example.com/api/v1/knowledgebase/kb-1/wiki/move-page");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ slug: "entity/acme", folder_id: "" });
    return Response.json({ data: { slug: "entity/acme", folder_id: "" } });
  });
  const input = { knowledgeBaseId: "kb-1", slug: "entity/acme", folderId: "" };
  expect(accepts("move_wiki_page", input)).toBe(true);
  expect(accepts("update_wiki_page", input)).toBe(false);
  await expect(weknoraActionHandlers.move_wiki_page(input, context)).resolves.toMatchObject({
    page: { folder_id: "" },
  });
});

it.each(["../secret", "entity/../secret", "entity/./secret", "entity//secret", "entity\\secret"])(
  "rejects unsafe wiki slug %s before fetching",
  async (slug) => {
    const fetcher = vi.fn();
    const context = createWeKnoraContext({ baseUrl: "https://weknora.example.com" }, "key", fetcher);
    await expect(weknoraActionHandlers.get_wiki_page({ knowledgeBaseId: "kb-1", slug }, context)).rejects.toMatchObject(
      { status: 400 },
    );
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("rejects schemas that advertise invalid resource IDs, metadata, or search scopes", () => {
  for (const name of [
    "delete_knowledge_base",
    "get_knowledge",
    "delete_knowledge",
    "get_chunk",
    "delete_chunk",
    "delete_faq_entries",
    "get_wiki_page",
    "delete_wiki_page",
    "get_session",
    "delete_session",
  ]) {
    expect(accepts(name, {}), name).toBe(false);
  }
  expect(
    accepts("upload_knowledge_file", {
      knowledgeBaseId: "kb-1",
      fileUrl: "https://example.com/file",
      metadata: { page: 3 },
    }),
  ).toBe(false);
  expect(
    accepts("upload_knowledge_file", {
      knowledgeBaseId: "kb-1",
      fileUrl: "https://example.com/file",
      metadata: { page: "3" },
    }),
  ).toBe(true);
  expect(accepts("search_knowledge_files", { recent: false })).toBe(false);
  expect(accepts("search_knowledge_files", { recent: true })).toBe(true);
  expect(accepts("search_knowledge_files", { keyword: "guide", recent: false })).toBe(true);
  expect(accepts("search_knowledge", { query: "guide", knowledgeBaseIds: [] })).toBe(false);
  expect(accepts("search_knowledge", { query: "guide", knowledgeIds: ["k-1"] })).toBe(true);
});

it("rejects unscoped retrieval and invalid embedding-only combinations before fetching", async () => {
  const fetcher = vi.fn(async () => Response.json({ data: [] }));
  const context = createWeKnoraContext({ baseUrl: "https://weknora.example.com" }, "key", fetcher);
  await expect(weknoraActionHandlers.search_knowledge({ query: "guide" }, context)).rejects.toMatchObject({
    status: 400,
  });
  await expect(
    weknoraActionHandlers.search_knowledge({ query: "guide", tagIds: ["tag"] }, context),
  ).rejects.toMatchObject({ status: 400 });
  for (const options of [
    {},
    { disableKeywordsMatch: true, disableVectorMatch: true },
    { disableKeywordsMatch: true, rerank: {} },
  ]) {
    await expect(
      weknoraActionHandlers.hybrid_search({ knowledgeBaseId: "kb-1", queryEmbedding: [0.1], ...options }, context),
    ).rejects.toMatchObject({ status: 400 });
  }
  expect(fetcher).not.toHaveBeenCalled();
  await weknoraActionHandlers.hybrid_search(
    { knowledgeBaseId: "kb-1", queryEmbedding: [0.1], disableKeywordsMatch: true, rerank: { enabled: false } },
    context,
  );
  expect(fetcher).toHaveBeenCalledOnce();
});
