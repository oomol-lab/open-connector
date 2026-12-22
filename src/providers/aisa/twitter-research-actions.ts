import type { ActionDefinition } from "../../core/types.ts";
import type { AisaActionRoute } from "./routes.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const communityUrl = s.string("Community permalink or numeric id.", { maxLength: 4096, minLength: 1 });
const cursorField = s.string("Opaque pagination cursor returned by a previous response.", {
  maxLength: 16384,
  minLength: 1,
});
const communityQuery = s.string("Search query for X (Twitter) communities.", { maxLength: 4096, minLength: 1 });
const communitySort = s.stringEnum("Community tweet sort order. Defaults to `relevance`.", ["recency", "relevance"]);
const relationshipBy = s.stringEnum(
  "Treat source and target as handles or numeric user ids. Defaults to id when a value is all digits.",
  ["handle", "id"],
);
const sourceField = s.string(
  "Source account (the potential follower). Handle without the leading @, or numeric user id.",
  { maxLength: 4096, minLength: 1 },
);
const targetField = s.string(
  "Target account (the potential followee). Handle without the leading @, or numeric user id.",
  { maxLength: 4096, minLength: 1 },
);
const hashtagField = s.string("Hashtag to search, with or without a leading #.", { maxLength: 4096, minLength: 1 });
const searchLimit = s.integer(
  "Optional page size (1–20). Requests cannot ask for more than 20 posts; the actual page size may be smaller. Use the response cursor for subsequent pages.",
  { maximum: 20, minimum: 1 },
);
const hashtagSection = s.stringEnum(
  "Hashtag feed section: `top` (default), `latest`, `people`, `photos`, or `videos`.",
  ["latest", "people", "photos", "top", "videos"],
);
const listUrl = s.string("List permalink or numeric id.", { maxLength: 4096, minLength: 1 });
const handlesField = s.array(
  "X (Twitter) profile handle without the leading @. Repeat this parameter for multiple handles.",
  s.string("One lookup value.", { minLength: 1 }),
  { maxItems: 50, minItems: 1 },
);
const idsField = s.array(
  "Numeric X (Twitter) user id. Repeat this parameter for multiple ids.",
  s.string("One lookup value.", { minLength: 1 }),
  { maxItems: 50, minItems: 1 },
);
const handleField = s.string("X (Twitter) profile handle without the leading @, or a numeric user id.", {
  maxLength: 4096,
  minLength: 1,
  pattern: "^[a-zA-Z0-9_]+$",
});
const profileBy = s.stringEnum(
  "Treat the path value as a handle or a numeric user id. Defaults to id when the value is all digits.",
  ["handle", "id"],
);
const idLimit = s.integer("Requested page size (1–5000).", { maximum: 5000, minimum: 1 });
const includePinnedField = s.boolean("When true, includes the pinned tweet when available.");
const includeRepliesField = s.boolean("When true, includes reply tweets. Defaults to false.");
const timelineLimit = s.integer("Requested page size (1–100). Best-effort; the actual page size may differ.", {
  maximum: 100,
  minimum: 1,
});
const postQuery = s.string(
  "Search query for public posts on X. Supported post-type operators include `include:nativeretweets`, `filter:nativeretweets`, and `filter:retweets`; `is:retweet` is not supported.",
  { maxLength: 4096, minLength: 1 },
);
const searchSection = s.stringEnum("Search section: `top` (default), `latest`, `people`, `photos`, or `videos`.", [
  "latest",
  "people",
  "photos",
  "top",
  "videos",
]);
const spaceUrl = s.string("Space permalink or id.", { maxLength: 4096, minLength: 1 });
const trimField = s.boolean("Optional: omit the author profile card and replies for a smaller response.");
const postUrl = s.string("Tweet permalink or numeric id.", { maxLength: 4096, minLength: 1 });
const urlsField = s.array(
  "Tweet permalink or numeric id. Repeat `url` for each tweet (max 200).",
  s.string("One lookup value.", { minLength: 1 }),
  { maxItems: 200, minItems: 1 },
);
const replySort = s.stringEnum("Reply sort order. Defaults to `relevance`.", ["likes", "recency", "relevance"]);
const allowLongTranscriptionField = s.boolean(
  "Allow AI transcription of videos longer than two minutes. Longer videos can take a minute or more; use a cost quote to check the maximum price.",
);
const twitterOutput = s.looseObject(
  "The X response returned by AIsa.",
  { data: s.looseObject("The requested X data.") },
  { required: [] },
);
const pageOutput = s.looseObject(
  "The X response returned by AIsa.",
  {
    data: s.looseObject(
      "The requested X data.",
      { page: s.looseObject("Pagination metadata including hasMore and nextCursor.") },
      { required: [] },
    ),
  },
  { required: [] },
);
const profileOutput = s.looseObject(
  "The X response returned by AIsa.",
  {
    data: s.looseObject(
      "The requested X data.",
      {
        profile: s.looseObject("Profile including handle, bio, avatar URL and privacy status."),
        metrics: s.looseObject("Follower, following and tweet counts."),
        lookupStatus: s.string("The upstream profile lookup status."),
      },
      { required: [] },
    ),
  },
  { required: [] },
);

export const twitterResearchActions: ActionDefinition[] = [
  defineProviderAction("aisa", {
    name: "get_twitter_community",
    description: "Get details of an X (Twitter) community.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Get details of an X (Twitter) community.", { url: communityUrl }, { optional: [] }),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_community_members",
    description: "List X (Twitter) community members.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) community members.",
      { cursor: cursorField, url: communityUrl },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "search_twitter_communities",
    description: "Search X (Twitter) communities.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Search X (Twitter) communities.",
      { cursor: cursorField, query: communityQuery },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_community_posts",
    description: "List X (Twitter) community tweets.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) community tweets.",
      { cursor: cursorField, sortBy: communitySort, url: communityUrl },
      { optional: ["cursor", "sortBy"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "check_twitter_follow_relationship",
    description: "Check X (Twitter) follow relationship.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Check X (Twitter) follow relationship.",
      { by: relationshipBy, source: sourceField, target: targetField },
      { optional: ["by"] },
    ),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "search_twitter_hashtag",
    description: "Search X (Twitter) by hashtag.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Search X (Twitter) by hashtag.",
      { cursor: cursorField, hashtag: hashtagField, limit: searchLimit, section: hashtagSection },
      { optional: ["cursor", "limit", "section"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_list",
    description: "Get details of an X (Twitter) list.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Get details of an X (Twitter) list.", { url: listUrl }, { optional: [] }),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_list_followers",
    description: "List followers of an X (Twitter) list.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List followers of an X (Twitter) list.",
      { cursor: cursorField, url: listUrl },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_list_members",
    description: "List members of an X (Twitter) list.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List members of an X (Twitter) list.",
      { cursor: cursorField, url: listUrl },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_list_posts",
    description: "List tweets from an X (Twitter) list.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List tweets from an X (Twitter) list.",
      { cursor: cursorField, url: listUrl },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_profiles",
    description: "Get up to 50 X (Twitter) profiles by handles or IDs.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Get up to 50 X (Twitter) profiles by handles or IDs.",
      { handles: handlesField, ids: idsField },
      { optional: ["handles", "ids"], minProperties: 1 },
    ),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_profile",
    description: "Get an X (Twitter) profile by handle or numeric ID.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Get an X (Twitter) profile by handle or numeric ID.",
      { handle: handleField, by: profileBy },
      { optional: ["by"] },
    ),
    outputSchema: profileOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_profile_about",
    description: "Get X (Twitter) account transparency details.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Get X (Twitter) account transparency details.",
      { handle: handleField, by: profileBy },
      { optional: ["by"] },
    ),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_followers",
    description: "List X (Twitter) profile followers.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) profile followers.",
      { handle: handleField, by: profileBy, cursor: cursorField },
      { optional: ["by", "cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_follower_ids",
    description: "List follower IDs of an X (Twitter) profile.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List follower IDs of an X (Twitter) profile.",
      { handle: handleField, by: profileBy, cursor: cursorField, limit: idLimit },
      { optional: ["by", "cursor", "limit"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_verified_followers",
    description: "List verified followers of an X (Twitter) profile.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List verified followers of an X (Twitter) profile.",
      { handle: handleField, by: profileBy, cursor: cursorField },
      { optional: ["by", "cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_following",
    description: "List accounts an X (Twitter) profile follows.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List accounts an X (Twitter) profile follows.",
      { handle: handleField, by: profileBy, cursor: cursorField },
      { optional: ["by", "cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_following_ids",
    description: "List following IDs of an X (Twitter) profile.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List following IDs of an X (Twitter) profile.",
      { handle: handleField, by: profileBy, cursor: cursorField, limit: idLimit },
      { optional: ["by", "cursor", "limit"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_subscriptions",
    description: "List X (Twitter) profile subscriptions.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) profile subscriptions.",
      { handle: handleField, by: profileBy, cursor: cursorField },
      { optional: ["by", "cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_profile_posts",
    description: "List X (Twitter) profile tweets.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) profile tweets.",
      {
        handle: handleField,
        by: profileBy,
        cursor: cursorField,
        includePinned: includePinnedField,
        includeReplies: includeRepliesField,
        limit: timelineLimit,
      },
      { optional: ["by", "cursor", "includePinned", "includeReplies", "limit"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "search_twitter_posts",
    description: "Search X (Twitter) posts or people.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Search X (Twitter) posts or people.",
      { cursor: cursorField, limit: searchLimit, query: postQuery, section: searchSection },
      { optional: ["cursor", "limit", "section"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_space",
    description: "Get details of an X (Twitter) Space.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Get details of an X (Twitter) Space.", { url: spaceUrl }, { optional: [] }),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_space_stream",
    description: "Get the HLS audio stream URL for an X (Twitter) Space.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Get the HLS audio stream URL for an X (Twitter) Space.",
      { url: spaceUrl },
      { optional: [] },
    ),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_post",
    description: "Get an X (Twitter) post by URL or ID.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Get an X (Twitter) post by URL or ID.",
      { trim: trimField, url: postUrl },
      { optional: ["trim"] },
    ),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_posts",
    description: "Get up to 200 X (Twitter) posts by URL or ID.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object("Get up to 200 X (Twitter) posts by URL or ID.", { urls: urlsField }, { optional: [] }),
    outputSchema: twitterOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_post_quotes",
    description: "List X (Twitter) posts quoting a specified post.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) posts quoting a specified post.",
      { cursor: cursorField, url: postUrl },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_post_replies",
    description: "List X (Twitter) tweet replies.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List X (Twitter) tweet replies.",
      { cursor: cursorField, sortBy: replySort, url: postUrl },
      { optional: ["cursor", "sortBy"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "list_twitter_post_reposts",
    description: "List accounts that retweeted a tweet.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "List accounts that retweeted a tweet.",
      { cursor: cursorField, url: postUrl },
      { optional: ["cursor"] },
    ),
    outputSchema: pageOutput,
  }),
  defineProviderAction("aisa", {
    name: "get_twitter_post_transcript",
    description:
      "Get the video transcript of an X (Twitter) post. Check the estimated cost before requesting video transcription, especially for videos over two minutes.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: s.object(
      "Get the video transcript of an X (Twitter) post. Check the estimated cost before requesting video transcription, especially for videos over two minutes.",
      { allowLongTranscription: allowLongTranscriptionField, url: postUrl },
      { optional: ["allowLongTranscription"] },
    ),
    outputSchema: twitterOutput,
  }),
];

export const twitterResearchRoutes: Record<string, AisaActionRoute> = {
  get_twitter_community: { path: "/apis/v1/twitter/communities", query: { url: "url" } },
  list_twitter_community_members: {
    path: "/apis/v1/twitter/communities/members",
    query: { cursor: "cursor", url: "url" },
  },
  search_twitter_communities: {
    path: "/apis/v1/twitter/communities/search",
    query: { cursor: "cursor", query: "query" },
  },
  list_twitter_community_posts: {
    path: "/apis/v1/twitter/communities/tweets",
    query: { cursor: "cursor", sortBy: "sortBy", url: "url" },
  },
  check_twitter_follow_relationship: {
    path: "/apis/v1/twitter/friendships",
    query: { by: "by", source: "source", target: "target" },
  },
  search_twitter_hashtag: {
    path: "/apis/v1/twitter/hashtags",
    query: { cursor: "cursor", hashtag: "hashtag", limit: "limit", section: "section" },
  },
  get_twitter_list: { path: "/apis/v1/twitter/lists", query: { url: "url" } },
  list_twitter_list_followers: { path: "/apis/v1/twitter/lists/followers", query: { cursor: "cursor", url: "url" } },
  list_twitter_list_members: { path: "/apis/v1/twitter/lists/members", query: { cursor: "cursor", url: "url" } },
  list_twitter_list_posts: { path: "/apis/v1/twitter/lists/tweets", query: { cursor: "cursor", url: "url" } },
  get_twitter_profiles: { path: "/apis/v1/twitter/profiles", query: { handles: "handle", ids: "id" } },
  get_twitter_profile: {
    path: "/apis/v1/twitter/profiles/{handle}",
    query: { by: "by" },
    pathParams: { handle: "handle" },
  },
  get_twitter_profile_about: {
    path: "/apis/v1/twitter/profiles/{handle}/about",
    query: { by: "by" },
    pathParams: { handle: "handle" },
  },
  list_twitter_followers: {
    path: "/apis/v1/twitter/profiles/{handle}/followers",
    query: { by: "by", cursor: "cursor" },
    pathParams: { handle: "handle" },
  },
  list_twitter_follower_ids: {
    path: "/apis/v1/twitter/profiles/{handle}/followers/ids",
    query: { by: "by", cursor: "cursor", limit: "limit" },
    pathParams: { handle: "handle" },
  },
  list_twitter_verified_followers: {
    path: "/apis/v1/twitter/profiles/{handle}/followers/verified",
    query: { by: "by", cursor: "cursor" },
    pathParams: { handle: "handle" },
  },
  list_twitter_following: {
    path: "/apis/v1/twitter/profiles/{handle}/following",
    query: { by: "by", cursor: "cursor" },
    pathParams: { handle: "handle" },
  },
  list_twitter_following_ids: {
    path: "/apis/v1/twitter/profiles/{handle}/following/ids",
    query: { by: "by", cursor: "cursor", limit: "limit" },
    pathParams: { handle: "handle" },
  },
  list_twitter_subscriptions: {
    path: "/apis/v1/twitter/profiles/{handle}/subscriptions",
    query: { by: "by", cursor: "cursor" },
    pathParams: { handle: "handle" },
  },
  list_twitter_profile_posts: {
    path: "/apis/v1/twitter/profiles/{handle}/tweets",
    query: {
      by: "by",
      cursor: "cursor",
      includePinned: "includePinned",
      includeReplies: "includeReplies",
      limit: "limit",
    },
    pathParams: { handle: "handle" },
  },
  search_twitter_posts: {
    path: "/apis/v1/twitter/search",
    query: { cursor: "cursor", limit: "limit", query: "query", section: "section" },
  },
  get_twitter_space: { path: "/apis/v1/twitter/spaces", query: { url: "url" } },
  get_twitter_space_stream: { path: "/apis/v1/twitter/spaces/stream", query: { url: "url" } },
  get_twitter_post: { path: "/apis/v1/twitter/tweets", query: { trim: "trim", url: "url" } },
  get_twitter_posts: { path: "/apis/v1/twitter/tweets/batch", query: { urls: "url" } },
  list_twitter_post_quotes: { path: "/apis/v1/twitter/tweets/quotes", query: { cursor: "cursor", url: "url" } },
  list_twitter_post_replies: {
    path: "/apis/v1/twitter/tweets/replies",
    query: { cursor: "cursor", sortBy: "sortBy", url: "url" },
  },
  list_twitter_post_reposts: { path: "/apis/v1/twitter/tweets/retweets", query: { cursor: "cursor", url: "url" } },
  get_twitter_post_transcript: {
    path: "/apis/v1/twitter/tweets/transcript",
    query: { allowLongTranscription: "allowLongTranscription", url: "url" },
    timeoutMs: 180_000,
  },
};
