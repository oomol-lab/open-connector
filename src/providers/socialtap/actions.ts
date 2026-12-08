import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "socialtap";

/** Platforms with a profile endpoint, looked up by handle. */
const profilePlatforms = [
  "tiktok",
  "instagram",
  "facebook",
  "youtube",
  "reddit",
  "threads",
  "x",
  "bluesky",
  "cosmos",
  "github",
  "kwai",
  "linkbio",
  "linkedin",
  "linkme",
  "linktree",
  "pinterest",
  "rumble",
  "snapchat",
  "truthsocial",
  "twitch",
];

/** Platforms with a list of a profile's posts, looked up by handle. */
const postsPlatforms = [
  "tiktok",
  "instagram",
  "facebook",
  "youtube",
  "reddit",
  "threads",
  "x",
  "bluesky",
  "cosmos",
  "kwai",
  "linkedin",
  "rumble",
  "truthsocial",
];

/** Platforms with a post endpoint, looked up by link. */
const postPlatforms = [
  "tiktok",
  "instagram",
  "facebook",
  "youtube",
  "reddit",
  "threads",
  "x",
  "bluesky",
  "cosmos",
  "fandom",
  "googlemaps",
  "kick",
  "kwai",
  "linkedin",
  "rumble",
  "telegram",
  "truthsocial",
];

/** Platforms with a list of a post's comments, looked up by link. */
const commentsPlatforms = [
  "tiktok",
  "instagram",
  "facebook",
  "youtube",
  "reddit",
  "threads",
  "x",
  "bluesky",
  "fandom",
  "hackernews",
  "linkedin",
  "rumble",
  "snapchat",
];

/** Platforms with a transcript endpoint, looked up by link. */
const transcriptPlatforms = [
  "tiktok",
  "instagram",
  "facebook",
  "youtube",
  "reddit",
  "x",
  "applepodcasts",
  "kick",
  "linkedin",
  "rumble",
  "spotify",
  "twitch",
];

/** Platforms with a keyword search for posts. */
const searchPostsPlatforms = [
  "tiktok",
  "instagram",
  "facebook",
  "youtube",
  "reddit",
  "threads",
  "x",
  "bluesky",
  "cosmos",
  "linkedin",
  "rumble",
];

/** Ad libraries with a keyword search. */
const searchAdsPlatforms = ["facebook", "tiktok", "google", "linkedin"];

const metaSchema = s.object("Request details SocialTap returns with every answer.", {
  requestId: s.nonEmptyString("The request identifier to quote when asking SocialTap for support."),
  platform: s.string("The platform ID of the endpoint that answered."),
  source: s.string("The kind of source that answered, such as api, page or captions."),
  cached: s.boolean("Whether the answer came from SocialTap's cache instead of a live read."),
  creditsCharged: s.nonNegativeInteger("The credits this request cost. A failed request costs none."),
  warnings: s.array(
    "Warnings about partial data or other conditions in a successful response.",
    s.object(
      "An upstream warning.",
      {
        code: s.string("The warning code, such as partial_data."),
        message: s.string("What happened and how to respond."),
        doc_url: s.string("The documentation URL for this warning."),
        fields: s.array("Paths of affected fields, when provided.", s.string("An affected field path.")),
      },
      { required: [], additionalProperties: true },
    ),
  ),
  creditsRemaining: s.nullableInteger("The account balance after this request, when reported."),
});

const pageSchema = s.object("Where this page sits in the list.", {
  hasMore: s.boolean("Whether another page can be read with nextCursor."),
  nextCursor: s.nullableString("Pass as cursor, with the same other inputs, to read the next page. Null at the end."),
  endReason: s.nullable(
    s.stringEnum(
      "Why the list ended: end, platform_limit (the platform serves no more pages) or max_pages. Null while hasMore is true.",
      ["end", "platform_limit", "max_pages"],
    ),
  ),
});

const profileRefSchema = s.looseObject("The account that published the item.", {
  id: s.nullableString("The platform's own identifier for the account."),
  username: s.nullableString("The handle without a leading at sign."),
  display_name: s.nullableString("The display name."),
  url: s.nullableString("The address of the profile."),
});

const profileSchema = s.looseObject(
  "A profile in SocialTap's shared shape. A field the platform does not show is null, never zero.",
  {
    platform: s.nonEmptyString("The platform ID."),
    id: s.nonEmptyString("The platform's own identifier for the account."),
    username: s.nullableString("The handle without a leading at sign."),
    display_name: s.nullableString("The display name, channel title or page name."),
    url: s.nonEmptyString("The address of the profile."),
    bio: s.nullableString("The profile's biography or description."),
    avatar_url: s.nullableString("The address of the profile picture."),
    is_verified: s.nullableBoolean("Whether the platform marks the account as verified."),
    is_private: s.nullableBoolean("Whether the account's posts are not public."),
    metrics: s.looseObject("Counts at fetch time, such as follower_count, following_count and post_count."),
  },
  { required: ["platform", "id", "url"] },
);

const postSchema = s.looseObject(
  "A post or video in SocialTap's shared shape. A field the platform does not show is null, never zero.",
  {
    platform: s.nonEmptyString("The platform ID."),
    id: s.nonEmptyString("The platform's own identifier for the post."),
    url: s.nonEmptyString("The address of the post."),
    type: s.nonEmptyString("The kind of post, such as video, image, carousel or text."),
    title: s.nullableString("The title, on platforms that have one."),
    text: s.nullableString("The caption or body text."),
    published_at: s.nullableString("When the post went public, as an RFC 3339 timestamp."),
    author: profileRefSchema,
    metrics: s.looseObject("Counts at fetch time, such as view_count, like_count and comment_count."),
  },
  { required: ["platform", "id", "url"] },
);

const commentSchema = s.looseObject(
  "A comment in SocialTap's shared shape. A field the platform does not show is null, never zero.",
  {
    platform: s.nonEmptyString("The platform ID."),
    id: s.nonEmptyString("The platform's own identifier for the comment."),
    post_id: s.nonEmptyString("The identifier of the post the comment is on."),
    parent_id: s.nullableString("The identifier of the comment this one replies to, or null for a top-level comment."),
    text: s.string("The comment text."),
    published_at: s.nullableString("When the comment was posted, as an RFC 3339 timestamp."),
    author: profileRefSchema,
    metrics: s.looseObject("Counts at fetch time, such as like_count and reply_count."),
  },
  { required: ["platform", "id", "text"] },
);

const transcriptSchema = s.looseObject("A transcript in SocialTap's shared shape.", {
  platform: s.nonEmptyString("The platform the media is on."),
  id: s.nonEmptyString("The platform's own identifier for the post or episode."),
  url: s.nonEmptyString("The address of the post or episode."),
  source: s.nonEmptyString(
    "Where the text came from: captions (the platform's caption track) or asr (speech-to-text).",
  ),
  language: s.nullableString("The BCP-47 language of the transcript, when known."),
  duration_ms: s.nullableInteger("The length of the media in milliseconds, when known."),
  text: s.string("The whole transcript as one string."),
  segments: s.array(
    "The transcript split into timed lines.",
    s.looseObject("One timed line of the transcript.", {
      start_ms: s.integer("Where the line starts, in milliseconds from the beginning."),
      end_ms: s.integer("Where the line ends, in milliseconds from the beginning."),
      text: s.string("The words in this line."),
    }),
  ),
});

const adSchema = s.looseObject(
  "An ad library entry in SocialTap's shared shape. A field the library does not disclose is null.",
  {
    platform: s.nonEmptyString("The platform ID of the ad library."),
    id: s.nonEmptyString("The library's own identifier for the ad."),
    url: s.nonEmptyString("The public library page of the ad."),
    type: s.nonEmptyString("The creative shape, such as image, video or carousel."),
    advertiser: profileRefSchema,
    is_active: s.nullableBoolean("Whether the ad is still running."),
    first_shown_at: s.nullableString("When the ad was first shown, as an RFC 3339 timestamp."),
    last_shown_at: s.nullableString("When the ad was last shown, as an RFC 3339 timestamp. Null while it runs."),
    creatives: s.array("The ad's creatives: its text, images, videos and links.", s.unknownObject("One creative.")),
  },
  { required: ["platform", "id", "url"] },
);

/** Inputs shared by every list action. */
const listInputs = {
  limit: s.positiveInteger("Items per page, up to the endpoint's page size, which is the default."),
  cursor: s.nonEmptyString(
    "The nextCursor of the previous page, with the other inputs unchanged. Omit it for the first page.",
  ),
};

const getAccountAction = defineProviderAction(service, {
  name: "get_account",
  operationType: "read",
  description: "Get the SocialTap account the connected API key belongs to, with its credit balance. Free to call.",
  requiredScopes: [],
  inputSchema: s.object("The input payload for reading the SocialTap account.", {}),
  outputSchema: s.object("The SocialTap account.", {
    id: s.nonEmptyString("The account identifier."),
    plan: s.nonEmptyString("The account's plan."),
    balance: s.integer("The credits the account owns, including those held by requests in flight."),
    available: s.integer("The credits new requests can use now."),
  }),
});

const getProfileAction = defineProviderAction(service, {
  name: "get_profile",
  operationType: "read",
  description:
    "Get a public profile by handle or link: name, biography, links, verification and follower counts, in the same fields on every platform.",
  requiredScopes: [],
  followUpActions: [`${service}.list_posts`],
  inputSchema: s.requiredObject("The input payload for a SocialTap profile lookup.", {
    platform: s.stringEnum("The platform the profile is on.", profilePlatforms),
    handle: s.nonWhitespaceString(
      "The account handle with or without a leading at sign, or a link to the profile. Some platforms also take a numeric account ID.",
      { maxLength: 2048 },
    ),
  }),
  outputSchema: s.object("The profile SocialTap returned.", { profile: profileSchema, meta: metaSchema }),
});

const listPostsAction = defineProviderAction(service, {
  name: "list_posts",
  operationType: "read",
  description:
    "List the posts or videos a public profile has published, newest first on most platforms, one page at a time. Each page is charged.",
  requiredScopes: [],
  followUpActions: [`${service}.get_post`, `${service}.list_comments`, `${service}.get_transcript`],
  inputSchema: s.object(
    "The input payload for listing a profile's posts with SocialTap.",
    {
      platform: s.stringEnum("The platform the profile is on.", postsPlatforms),
      handle: s.nonWhitespaceString("The account handle with or without a leading at sign, or a link to the profile.", {
        maxLength: 2048,
      }),
      since: s.nonEmptyString(
        "Only posts at or after this time: an RFC 3339 timestamp or a date such as 2026-10-01. A newest-first list stops there, so older pages are not fetched or charged.",
      ),
      until: s.nonEmptyString("Only posts before this time: an RFC 3339 timestamp or a date."),
      ...listInputs,
    },
    { optional: ["since", "until", "limit", "cursor"] },
  ),
  outputSchema: s.object("One page of a profile's posts.", {
    posts: s.array("The items on this page.", postSchema),
    page: pageSchema,
    meta: metaSchema,
  }),
});

const getPostAction = defineProviderAction(service, {
  name: "get_post",
  operationType: "read",
  description: "Get a public post or video by link: its text, media, author and engagement counts.",
  requiredScopes: [],
  followUpActions: [`${service}.list_comments`, `${service}.get_transcript`],
  inputSchema: s.requiredObject("The input payload for a SocialTap post lookup.", {
    platform: s.stringEnum("The platform the post is on.", postPlatforms),
    url: s.url("The link to the post or video."),
  }),
  outputSchema: s.object("The post SocialTap returned.", { post: postSchema, meta: metaSchema }),
});

const listCommentsAction = defineProviderAction(service, {
  name: "list_comments",
  operationType: "read",
  description: "List the public comments on a post or video, one page at a time. Each page is charged.",
  requiredScopes: [],
  inputSchema: s.object(
    "The input payload for listing a post's comments with SocialTap.",
    {
      platform: s.stringEnum("The platform the post is on.", commentsPlatforms),
      url: s.url("The link to the post or video."),
      ...listInputs,
    },
    { optional: ["limit", "cursor"] },
  ),
  outputSchema: s.object("One page of a post's comments.", {
    comments: s.array("The items on this page.", commentSchema),
    page: pageSchema,
    meta: metaSchema,
  }),
});

const getTranscriptAction = defineProviderAction(service, {
  name: "get_transcript",
  operationType: "read",
  description:
    "Get the timed transcript of a video, livestream or podcast episode by link, from the platform's captions or from speech-to-text when it has none.",
  requiredScopes: [],
  inputSchema: s.object(
    "The input payload for a SocialTap transcript.",
    {
      platform: s.stringEnum("The platform the media is on.", transcriptPlatforms),
      url: s.url("The link to the video or episode."),
      lang: s.nonEmptyString(
        "The preferred caption language as a BCP-47 tag such as en or pt-BR. Facebook, Instagram and LinkedIn do not take it.",
        { maxLength: 35 },
      ),
      transcribe_audio: s.boolean(
        "Whether to use speech-to-text on media without captions. Omitted, short media is transcribed and longer media is not; true transcribes any length; false never does. Speech-to-text is priced per minute: see https://socialtap.dev/pricing/.",
      ),
    },
    { optional: ["lang", "transcribe_audio"] },
  ),
  outputSchema: s.object("The transcript SocialTap returned.", { transcript: transcriptSchema, meta: metaSchema }),
});

const searchPostsAction = defineProviderAction(service, {
  name: "search_posts",
  operationType: "read",
  description: "Search a platform's public posts or videos by keyword, one page at a time. Each page is charged.",
  requiredScopes: [],
  followUpActions: [`${service}.get_post`, `${service}.list_comments`],
  inputSchema: s.object(
    "The input payload for a SocialTap post search.",
    {
      platform: s.stringEnum("The platform to search.", searchPostsPlatforms),
      query: s.nonWhitespaceString("The words to search for.", { maxLength: 500 }),
      ...listInputs,
    },
    { optional: ["limit", "cursor"] },
  ),
  outputSchema: s.object("One page of matching posts.", {
    posts: s.array("The items on this page.", postSchema),
    page: pageSchema,
    meta: metaSchema,
  }),
});

const searchAdsAction = defineProviderAction(service, {
  name: "search_ads",
  operationType: "read",
  description:
    "Search a public ad library (Google requires a website domain or URL; other platforms use keywords): Meta's Ad Library (facebook), the TikTok Ad Library, the Google Ads Transparency Center or the LinkedIn Ad Library. Each page is charged.",
  requiredScopes: [],
  inputSchema: s.object(
    "The input payload for a SocialTap ad library search.",
    {
      platform: s.stringEnum("The ad library to search.", searchAdsPlatforms),
      query: s.nonWhitespaceString(
        "A website domain or URL for Google, such as lululemon.com; search keywords for other platforms.",
        { maxLength: 500 },
      ),
      country: s.stringPattern("^[A-Za-z]{2}$", {
        description: "Only ads shown in this country, as an ISO 3166-1 alpha-2 code such as US.",
      }),
      ...listInputs,
    },
    { optional: ["country", "limit", "cursor"] },
  ),
  outputSchema: s.object("One page of matching ads.", {
    ads: s.array("The items on this page.", adSchema),
    page: pageSchema,
    meta: metaSchema,
  }),
});

const callEndpointAction = defineProviderAction(service, {
  name: "call_endpoint",
  operationType: "read",
  description:
    "Call any SocialTap endpoint by its ID, such as tiktok.comments or youtube.search_posts, with that endpoint's parameters. The endpoints and their parameters are listed at https://socialtap.dev/docs/reference/.",
  requiredScopes: [],
  inputSchema: s.object(
    "The input payload for calling a SocialTap endpoint.",
    {
      endpoint: s.stringPattern("^[a-z0-9]+\\.[a-z0-9_]+$", {
        description: "The endpoint ID: the platform ID and the endpoint name joined by a dot, such as instagram.reels.",
      }),
      params: s.record(
        "The endpoint's query parameters by name, such as url, handle, query, cursor or limit.",
        s.union([s.string(), s.number(), s.boolean()]),
      ),
    },
    { optional: ["params"] },
  ),
  outputSchema: s.object("The endpoint's answer.", {
    data: s.unknown("The endpoint's data: one item, or the items on this page for a list endpoint."),
    page: s.nullable(pageSchema),
    meta: metaSchema,
  }),
});

export const socialtapActions: ActionDefinition[] = [
  getAccountAction,
  getProfileAction,
  listPostsAction,
  getPostAction,
  listCommentsAction,
  getTranscriptAction,
  searchPostsAction,
  searchAdsAction,
  callEndpointAction,
];
