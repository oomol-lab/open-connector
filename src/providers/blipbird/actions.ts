import type { ProviderActionDefinition } from "../../core/provider-definition.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "blipbird";

const nonEmptyString = (description: string) => s.string(description, { minLength: 1 });
const cursor = s.string("The pagination cursor. Use an empty string or omit it for the first page.");
const tweetId = s.string("Numeric Tweet ID as a string.", { pattern: "^[0-9]+$" });
const userName = nonEmptyString("The X screen name without the @ prefix.");
const userId = s.string("The numeric X user ID, passed as a string to preserve precision.", { pattern: "^[0-9]+$" });
const unixTime = s.integer("A Unix timestamp in seconds.");
const queryType = s.stringEnum("The search result ordering.", ["Latest", "Top"]);
const replyQueryType = s.stringEnum("The reply result ordering.", ["Relevance", "Latest"]);
const rawObject = s.looseObject("Additional upstream fields returned by Blipbird.");
const userSchema = s.looseObject("A Blipbird user object.", {
  type: s.string("The upstream object type."),
  id: s.string("The unique identifier of the user."),
  userName: s.string("The X screen name of the user."),
  screen_name: s.string("Screen name in search and follower results."),
  name: s.string("The display name of the user."),
  url: s.string("The x.com profile URL."),
  description: s.string("The user's profile description."),
  location: s.string("The user's self-declared location."),
  profilePicture: s.string("The URL of the user's profile image."),
  coverPicture: s.string("The URL of the user's cover image."),
  followers: s.integer("The number of followers."),
  following: s.integer("The number of accounts followed by the user."),
  isBlueVerified: s.boolean("Whether the user has X Blue verification."),
  verifiedType: s.string("The verification type, when present."),
  canDm: s.boolean("Whether the user can receive direct messages."),
  createdAt: s.string("The upstream account creation timestamp."),
  favouritesCount: s.integer("The number of favorites."),
  mediaCount: s.integer("The number of media posts."),
  statusesCount: s.integer("The number of status updates."),
  unavailable: s.boolean("Whether the account is unavailable."),
  unavailableReason: s.string("The reason the account is unavailable."),
});

const tweetSchema = s.looseObject("A Blipbird Tweet object.", {
  type: s.string("The upstream object type."),
  id: s.string("The unique identifier of the Tweet."),
  url: s.string("The x.com URL of the Tweet."),
  text: s.string("The text content of the Tweet."),
  source: s.string("The client or source that posted the Tweet."),
  retweetCount: s.integer("The number of retweets."),
  replyCount: s.integer("The number of replies."),
  likeCount: s.integer("The number of likes."),
  quoteCount: s.integer("The number of quotes."),
  viewCount: s.integer("The number of views."),
  bookmarkCount: s.integer("The number of bookmarks."),
  createdAt: s.string("The upstream Tweet creation timestamp."),
  lang: s.string("The language code of the Tweet."),
  isReply: s.boolean("Whether the Tweet is a reply."),
  inReplyToId: s.string("The Tweet ID being replied to."),
  conversationId: s.string("The conversation ID."),
  inReplyToUserId: s.string("The user ID being replied to."),
  inReplyToUsername: s.string("The screen name being replied to."),
  author: userSchema,
  entities: rawObject,
  quoted_tweet: s.nullable(rawObject),
  retweeted_tweet: s.nullable(rawObject),
});

const statusFields = {
  code: s.integer("The upstream result code."),
  status: s.string("The upstream request status."),
  message: s.string("The upstream status or error message."),
  msg: s.string("The upstream status or error message."),
};

const paginationFields = {
  has_next_page: s.boolean("Whether another page is available."),
  next_cursor: s.string("The cursor to pass to the next request."),
};

const accountInfoOutputSchema = s.object(
  "Remaining Blipbird account credit information.",
  {
    recharge_credits: s.integer("Balance in credits (100,000 credits per USD)."),
  },
  { optional: ["recharge_credits"] },
);

const getUserInputSchema = s.object(
  "Input for retrieving a user profile by screen name.",
  { userName },
  { required: ["userName"] },
);

const getUserOutputSchema = s.object(
  "Blipbird response containing a single user profile.",
  {
    data: userSchema,
    ...statusFields,
  },
  { optional: ["data", "code", "status", "msg", "message"] },
);

const batchGetUsersInputSchema = s.object(
  "Input for retrieving multiple users by X user IDs.",
  {
    userIds: s.array("The X user IDs to retrieve.", userId, { minItems: 1, maxItems: 100 }),
  },
  { required: ["userIds"] },
);

const usersOutputSchema = s.object(
  "Blipbird response containing user objects.",
  {
    users: s.array("The users returned by the endpoint.", userSchema),
    ...paginationFields,
    ...statusFields,
  },
  { optional: ["users", "has_next_page", "next_cursor", "code", "status", "msg", "message"] },
);

const searchUsersInputSchema = s.object(
  "Input for searching X users by keyword.",
  {
    query: nonEmptyString("The keyword to search for."),
    cursor,
  },
  { optional: ["cursor"] },
);

const userTimelineInputSchema = {
  ...s.object(
    "Input for retrieving a user's tweets by user ID or screen name.",
    {
      userId,
      userName,
      cursor,
      includeReplies: s.boolean("Whether to include replies in the returned tweets."),
    },
    { optional: ["userId", "userName", "cursor", "includeReplies"] },
  ),
  anyOf: [{ required: ["userId"] }, { required: ["userName"] }],
};

const userIdTimelineInputSchema = s.object(
  "Input for retrieving a user's profile timeline by user ID.",
  {
    userId,
    cursor,
    includeReplies: s.boolean("Whether to include replies in the returned tweets."),
  },
  { optional: ["cursor", "includeReplies"] },
);

const tweetPageOutputSchema = s.object(
  "Blipbird response containing Tweet objects and pagination metadata.",
  {
    tweets: s.array("The Tweets returned by the endpoint.", tweetSchema),
    ...paginationFields,
    ...statusFields,
  },
  { optional: ["tweets", "has_next_page", "next_cursor", "code", "status", "msg", "message"] },
);

const lastTweetsOutputSchema = s.looseObject("Recent posts and a separate pinned post.", {
  data: s.looseObject("Timeline content.", {
    tweets: s.array("Recent posts in timeline order.", tweetSchema),
    pin_tweet: s.nullable(tweetSchema),
  }),
  ...paginationFields,
  ...statusFields,
});

const getTweetsInputSchema = s.object(
  "Input for retrieving Tweets by ID.",
  {
    tweetIds: s.array("The Tweet IDs to retrieve.", tweetId, { minItems: 1, maxItems: 100 }),
  },
  { required: ["tweetIds"] },
);

const getArticleInputSchema = s.object(
  "Input for retrieving an X article by Tweet ID.",
  {
    tweetId,
  },
  { required: ["tweetId"] },
);

const articleOutputSchema = s.object(
  "Blipbird response containing an X article.",
  {
    article: rawObject,
    ...statusFields,
  },
  { optional: ["article", "code", "status", "msg", "message"] },
);

const tweetRepliesLegacyInputSchema = s.object(
  "Input for retrieving replies to an original Tweet with the legacy replies endpoint.",
  {
    tweetId,
    sinceTime: unixTime,
    untilTime: unixTime,
    cursor,
  },
  { optional: ["sinceTime", "untilTime", "cursor"] },
);

const tweetRepliesInputSchema = s.object(
  "Input for retrieving replies to a Tweet.",
  {
    tweetId,
    cursor,
    queryType: replyQueryType,
  },
  { optional: ["cursor", "queryType"] },
);

const tweetThreadInputSchema = s.object(
  "Input for retrieving the conversation context around a Tweet.",
  {
    tweetId,
    cursor,
  },
  { optional: ["cursor"] },
);

const timedTweetPageInputSchema = s.object(
  "Input for retrieving a paginated Tweet collection with optional time bounds.",
  {
    tweetId,
    sinceTime: unixTime,
    untilTime: unixTime,
    includeReplies: s.boolean("Whether to include replies in the returned Tweets."),
    cursor,
  },
  { optional: ["sinceTime", "untilTime", "includeReplies", "cursor"] },
);

const advancedSearchInputSchema = s.object(
  "Input for advanced Tweet search.",
  {
    query: nonEmptyString("The advanced search query."),
    queryType,
    cursor,
  },
  { optional: ["cursor"] },
);

const mentionsInputSchema = s.object(
  "Input for retrieving Tweets that mention a user.",
  {
    userName,
    sinceTime: unixTime,
    untilTime: unixTime,
    cursor,
  },
  { optional: ["sinceTime", "untilTime", "cursor"] },
);

const retweetersInputSchema = s.object(
  "Input for retrieving users who retweeted a Tweet.",
  {
    tweetId,
    cursor,
  },
  { optional: ["cursor"] },
);

const followersInputSchema = s.object(
  "Input for retrieving a user's followers.",
  {
    userName,
    cursor,
  },
  { optional: ["cursor"] },
);

const followersIdsInputSchema = {
  ...s.object(
    "Input for retrieving follower IDs by user ID or screen name.",
    {
      userName,
      userId,
      cursor,
    },
    { optional: ["userName", "userId", "cursor"] },
  ),
  anyOf: [{ required: ["userId"] }, { required: ["userName"] }],
};

const followingInputSchema = s.object(
  "Input for retrieving users followed by a screen name.",
  {
    userName,
    cursor,
  },
  { optional: ["cursor"] },
);

const followersOutputSchema = s.object(
  "Blipbird response containing follower users.",
  {
    followers: s.array("The follower users returned by the endpoint.", userSchema),
    ...paginationFields,
    ...statusFields,
  },
  { optional: ["followers", "has_next_page", "next_cursor", "code", "status", "msg", "message"] },
);

const followersIdsOutputSchema = s.object(
  "Blipbird response containing follower IDs.",
  {
    ids: s.array("The follower IDs returned by the endpoint.", s.string("A follower user ID.")),
    ...paginationFields,
    ...statusFields,
  },
  { optional: ["ids", "has_next_page", "next_cursor", "code", "status", "msg", "message"] },
);

const verifiedFollowersInputSchema = s.object(
  "Input for retrieving verified followers by user ID.",
  {
    userId,
    cursor,
  },
  { optional: ["cursor"] },
);

const followingsOutputSchema = s.object(
  "Blipbird response containing followed users.",
  {
    followings: s.array("The followed users returned by the endpoint.", userSchema),
    ...paginationFields,
    ...statusFields,
  },
  { optional: ["followings", "has_next_page", "next_cursor", "code", "status", "msg", "message"] },
);

const checkFollowInputSchema = s.object(
  "Input for checking the relationship between two X users.",
  {
    sourceUserName: nonEmptyString("The source user's screen name."),
    targetUserName: nonEmptyString("The target user's screen name."),
  },
  { required: ["sourceUserName", "targetUserName"] },
);

const checkFollowOutputSchema = s.object(
  "Blipbird response containing follow relationship flags.",
  {
    data: s.object(
      "Follow relationship flags.",
      {
        following: s.boolean("Whether the source user follows the target user."),
        followed_by: s.boolean("Whether the source user is followed by the target user."),
      },
      { optional: ["following", "followed_by"] },
    ),
    ...statusFields,
  },
  { optional: ["data", "code", "status", "msg", "message"] },
);

const listTweetsInputSchema = s.object(
  "Input for retrieving Tweets from a list.",
  {
    listId: nonEmptyString("The X List ID."),
    sinceTime: unixTime,
    untilTime: unixTime,
    includeReplies: s.boolean("Whether to include replies in the returned Tweets."),
    cursor,
  },
  { optional: ["sinceTime", "untilTime", "includeReplies", "cursor"] },
);

const listTimelineInputSchema = s.object(
  "Input for retrieving a list timeline.",
  {
    listId: nonEmptyString("The X List ID."),
    cursor,
  },
  { optional: ["cursor"] },
);

const listMembersInputSchema = s.object(
  "Input for retrieving list users.",
  {
    listId: nonEmptyString("The X List ID."),
    cursor,
  },
  { optional: ["cursor"] },
);

const membersOutputSchema = s.object(
  "Blipbird response containing member users.",
  {
    members: s.array("The member users returned by the endpoint.", userSchema),
    ...paginationFields,
    ...statusFields,
  },
  { optional: ["members", "has_next_page", "next_cursor", "code", "status", "msg", "message"] },
);

const communityInputSchema = s.object(
  "Input for retrieving information about a community.",
  {
    communityId: nonEmptyString("The X Community ID."),
  },
  { required: ["communityId"] },
);

const communityPageInputSchema = s.object(
  "Input for retrieving a paginated community collection.",
  {
    communityId: nonEmptyString("The X Community ID."),
    cursor,
  },
  { optional: ["cursor"] },
);

const communityInfoOutputSchema = s.object(
  "Blipbird response containing community information.",
  {
    community_info: rawObject,
    ...statusFields,
  },
  { optional: ["community_info", "code", "status", "msg", "message"] },
);

const trendsInputSchema = s.object(
  "Input for retrieving X trends by WOEID.",
  {
    woeid: s.integer("The Where On Earth ID for the trend location.", { minimum: 1 }),
    count: s.integer("The number of trends to return.", { minimum: 1, maximum: 9999 }),
  },
  { optional: ["count"] },
);

const trendsOutputSchema = s.object(
  "Blipbird response containing trends.",
  {
    trends: s.array("The trends returned by the endpoint.", rawObject),
    metadata: s.looseObject("Location, timestamp and suggested refresh interval."),
    ...statusFields,
  },
  { optional: ["trends", "metadata", "code", "status", "msg", "message"] },
);

function defineBlipbirdAction(input: {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}): ProviderActionDefinition {
  return defineProviderAction(service, {
    name: input.name,
    operationType: "read",
    description: input.description,
    requiredScopes: [],
    inputSchema: input.inputSchema,
    outputSchema: input.outputSchema,
  });
}

export const blipbirdActions: ProviderActionDefinition[] = [
  defineBlipbirdAction({
    name: "get_account_info",
    description: "Retrieve Blipbird account credit information for the API key.",
    inputSchema: s.object("No input is required for this action.", {}),
    outputSchema: accountInfoOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user",
    description: "Retrieve an X user profile by screen name.",
    inputSchema: getUserInputSchema,
    outputSchema: getUserOutputSchema,
  }),
  defineBlipbirdAction({
    name: "batch_get_users",
    description: "Retrieve multiple X user profiles by user ID.",
    inputSchema: batchGetUsersInputSchema,
    outputSchema: usersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "search_users",
    description: "Search X users by keyword.",
    inputSchema: searchUsersInputSchema,
    outputSchema: usersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_last_tweets",
    description: "Retrieve the latest Tweets from a user by user ID or screen name.",
    inputSchema: userTimelineInputSchema,
    outputSchema: lastTweetsOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_timeline",
    description: "Retrieve a user's profile timeline by user ID.",
    inputSchema: userIdTimelineInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_subscriptions",
    description: "List the X creators an account subscribes to.",
    inputSchema: s.object("Account and optional page cursor.", { userId, cursor }, { optional: ["cursor"] }),
    outputSchema: usersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_mentions",
    description: "Retrieve Tweets mentioning a user.",
    inputSchema: mentionsInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_tweets",
    description: "Retrieve Tweets by Tweet IDs.",
    inputSchema: getTweetsInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_article",
    description: "Retrieve an X article by Tweet ID.",
    inputSchema: getArticleInputSchema,
    outputSchema: articleOutputSchema,
  }),
  defineBlipbirdAction({
    name: "advanced_search_tweets",
    description: "Run an advanced Twitter search query.",
    inputSchema: advancedSearchInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_tweet_replies_legacy",
    description: "Retrieve replies to an original Tweet with the legacy replies endpoint.",
    inputSchema: tweetRepliesLegacyInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_tweet_replies",
    description: "Retrieve replies to a Tweet with Blipbird V2 sorting.",
    inputSchema: tweetRepliesInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_tweet_quotes",
    description: "Retrieve quote Tweets for a Tweet.",
    inputSchema: timedTweetPageInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_tweet_retweeters",
    description: "Retrieve users who retweeted a Tweet.",
    inputSchema: retweetersInputSchema,
    outputSchema: usersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_tweet_thread_context",
    description: "Retrieve the conversation context around a Tweet.",
    inputSchema: tweetThreadInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_followers",
    description: "Retrieve followers for a user by screen name.",
    inputSchema: followersInputSchema,
    outputSchema: followersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_follower_ids",
    description: "Retrieve follower IDs for a user by user ID or screen name.",
    inputSchema: followersIdsInputSchema,
    outputSchema: followersIdsOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_verified_followers",
    description: "Retrieve verified followers for a user by user ID.",
    inputSchema: verifiedFollowersInputSchema,
    outputSchema: followersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_user_followings",
    description: "Retrieve users followed by a screen name.",
    inputSchema: followingInputSchema,
    outputSchema: followingsOutputSchema,
  }),
  defineBlipbirdAction({
    name: "check_follow_relationship",
    description: "Check whether one X user follows or is followed by another user.",
    inputSchema: checkFollowInputSchema,
    outputSchema: checkFollowOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_list_tweets",
    description: "Retrieve Tweets from an X List.",
    inputSchema: listTweetsInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_list_timeline",
    description: "Retrieve timeline Tweets from an X List.",
    inputSchema: listTimelineInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_list_members",
    description: "Retrieve members of an X List.",
    inputSchema: listMembersInputSchema,
    outputSchema: membersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_list_followers",
    description: "Retrieve followers of an X List.",
    inputSchema: listMembersInputSchema,
    outputSchema: followersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_community_info",
    description: "Retrieve information about an X Community.",
    inputSchema: communityInputSchema,
    outputSchema: communityInfoOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_community_members",
    description: "Retrieve members of an X Community.",
    inputSchema: communityPageInputSchema,
    outputSchema: membersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_community_moderators",
    description: "Retrieve moderators of an X Community.",
    inputSchema: communityPageInputSchema,
    outputSchema: membersOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_community_tweets",
    description: "Retrieve Tweets from an X Community.",
    inputSchema: communityPageInputSchema,
    outputSchema: tweetPageOutputSchema,
  }),
  defineBlipbirdAction({
    name: "get_trends",
    description: "Retrieve X trends for a WOEID location.",
    inputSchema: trendsInputSchema,
    outputSchema: trendsOutputSchema,
  }),
];
