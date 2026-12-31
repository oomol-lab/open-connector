import { Validator } from "@cfworker/json-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { setupProviderFetchTest, stubFetch } from "../provider-test-fetch.ts";
import { hackernewsActions } from "./actions.ts";
import { executors } from "./executors.ts";

let restoreFetch: () => void;

beforeEach(() => {
  restoreFetch = setupProviderFetchTest();
});

afterEach(() => restoreFetch());

describe("Hacker News search output", () => {
  it.each([
    ["search_posts", { query: "example", page: 0, size: 5 }],
    ["get_latest_posts", { page: 0, size: 5 }],
  ])("accepts Algolia's page metadata and comments without points from %s", async (name, input) => {
    stubFetch(() =>
      Response.json({
        exhaustive: { nbHits: false, typo: true },
        exhaustiveNbHits: false,
        exhaustiveTypo: true,
        hits: [
          { objectID: "1", title: "Example", author: "alice", points: 1, _tags: ["story"] },
          { objectID: "2", comment_text: "Example", author: "bob", points: null, _tags: ["comment"] },
        ],
        hitsPerPage: 5,
        nbHits: 2,
        nbPages: 1,
        page: 0,
        params: "hitsPerPage=5&advancedSyntax=true",
        processingTimeMS: 1,
        processingTimingsMS: { total: 1 },
        query: "example",
        serverTimeMS: 2,
      }),
    );
    const result = await executors[`hackernews.${name}`]!(input, { getCredential: async () => undefined });
    const action = hackernewsActions.find((candidate) => candidate.name === name)!;

    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(new Validator(action.outputSchema).validate(result.output).errors).toEqual([]);
  });
});

describe("Hacker News input", () => {
  it.each([
    ["search_posts", { query: "example" }],
    ["get_latest_posts", {}],
    ["get_item_with_id", { item_id: 8863 }],
  ])("does not require the defaulted inputs of %s", (name, input) => {
    const action = hackernewsActions.find((candidate) => candidate.name === name)!;

    expect(validateActionInput(action, input)).toEqual({ valid: true, errors: [] });
  });
});
