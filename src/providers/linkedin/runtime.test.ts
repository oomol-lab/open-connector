import type { OAuthProviderContext } from "../provider-executors.ts";

import { describe, expect, it, vi } from "vitest";
import { communityHandlers } from "../linkedin_community/runtime.ts";
import { linkedinActionHandlers } from "./runtime.ts";

const authorUrn = "urn:li:person:abc";
const plainText = "Launch day (finally) [v2] | 50% off_now";
const escapedText = "Launch day \\(finally\\) \\[v2\\] \\| 50% off\\_now";

function fixture() {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:1" } }),
  );
  const context = { accessToken: "fixture-token", fetcher } as unknown as OAuthProviderContext;
  const sentCommentary = () => JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).commentary;
  return { context, sentCommentary };
}

describe("LinkedIn commentary", () => {
  it.each([
    ["create_text_post", {}],
    ["create_article_post", { sourceUrl: "https://example.com/post" }],
    ["create_image_post", { imageUrn: "urn:li:image:1" }],
    ["create_reshare", { parentPostUrn: "urn:li:share:2" }],
  ])("escapes reserved characters in %s", async (action, extra) => {
    const { context, sentCommentary } = fixture();
    await linkedinActionHandlers[action]!({ authorUrn, commentary: plainText, ...extra }, context);
    expect(sentCommentary()).toBe(escapedText);
  });

  it("escapes reserved characters in LinkedIn Community posts", async () => {
    const { context, sentCommentary } = fixture();
    await communityHandlers.create_post!({ authorUrn, commentary: plainText }, context);
    expect(sentCommentary()).toBe(escapedText);
  });

  it.each([
    ["word hashtags", "Read this #opensource (#dev)", "Read this #opensource \\(#dev\\)"],
    ["comma-separated hashtags", "#AI,#ML", "#AI,#ML"],
    ["a hashtag after Unicode punctuation", "标签：#开源", "标签：#开源"],
    ["a hashtag after an emoji", "🚀#Launch", "🚀#Launch"],
    ["a hash inside a word", "abc#def", "abc\\#def"],
    ["a hash inside a URL", "https://example.com/a#b", "https://example.com/a\\#b"],
    ["a URL fragment after a slash", "https://example.com/#intro #news", "https://example.com/\\#intro #news"],
    ["mentions", "Thanks @[Dev Co](urn:li:organization:24)", "Thanks @[Dev Co](urn:li:organization:24)"],
    ["a mention name", "@[Dev (Co)](urn:li:organization:24)", "@[Dev \\(Co\\)](urn:li:organization:24)"],
    ["an escaped mention name", "@[Dev \\(Co\\)](urn:li:person:a-1)", "@[Dev \\(Co\\)](urn:li:person:a-1)"],
    ["mentions without a name", "Thanks @(urn:li:person:a-1)", "Thanks @(urn:li:person:a-1)"],
    ["a hashtag template value", "{hashtag|#|my_tag}", "{hashtag|#|my\\_tag}"],
    ["hashtag templates", "{hashtag|\\#|MyTag} done", "{hashtag|\\#|MyTag} done"],
    ["an email address", "me@example.com", "me\\@example.com"],
    ["a backslash", "C:\\temp", "C:\\\\temp"],
  ])("handles %s", async (_label, commentary, expected) => {
    const { context, sentCommentary } = fixture();
    await linkedinActionHandlers.create_text_post!({ authorUrn, commentary }, context);
    expect(sentCommentary()).toBe(expected);
  });
});
