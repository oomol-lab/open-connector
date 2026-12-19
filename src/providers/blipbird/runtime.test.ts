import { describe, expect, it } from "vitest";
import { blipbirdHandlers, validateBlipbirdKey } from "./runtime.ts";

function contextFor(body: unknown, status = 200) {
  const requests: Request[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    requests.push(new Request(url, init));
    return Response.json(body, { status });
  };
  return { context: { apiKey: "sample-key", fetcher }, requests };
}

describe("Blipbird reads", () => {
  it("checks a zero balance without using a billable profile lookup", async () => {
    const { context, requests } = contextFor({ recharge_credits: 0 });
    await expect(validateBlipbirdKey(context)).resolves.toEqual({ metadata: { rechargeCredits: 0 } });
    expect(requests.map((r) => r.url)).toEqual(["https://api.blipbird.com/oapi/my/info"]);
    expect(requests[0]?.headers.get("x-api-key")).toBe("sample-key");
  });
  it("rejects a malformed balance", async () => {
    await expect(validateBlipbirdKey(contextFor({}).context)).rejects.toMatchObject({ status: 502 });
  });
  it("distinguishes invalid setup credentials from revoked keys at runtime", async () => {
    const { context } = contextFor({ message: "invalid key" }, 403);
    await expect(validateBlipbirdKey(context)).rejects.toMatchObject({ status: 400 });
    await expect(blipbirdHandlers.get_user({ userName: "test" }, context)).rejects.toMatchObject({ status: 403 });
  });
  it("treats an HTTP 200 lookup error as an error", async () => {
    const { context } = contextFor({ status: "error", msg: "user not found" });
    await expect(blipbirdHandlers.get_user({ userName: "missing" }, context)).rejects.toThrow("user not found");
  });
  it.each([
    [{ status: "error", msg: "Too many requests" }, { status: 429 }],
    [{ status: "failed", code: "rate_limit_exceeded" }, { status: 429 }],
    [
      { status: "error", message: "Insufficient credits" },
      { status: 402, code: "insufficient_credit" },
    ],
    [{ status: "failed", msg: "Invalid API key" }, { status: 401 }],
    [{ status: "error", code: "403", msg: "Invalid key" }, { status: 403 }],
    [
      { status: "error", code: 402, msg: "See rate limit policy" },
      { status: 402, code: "insufficient_credit" },
    ],
    [{ status: "error", code: 503, msg: "Invalid upstream response" }, { status: 503 }],
    [{ status: "error", msg: "Upstream failed" }, { status: 500 }],
    [{ status: "error", msg: "Could not load rate limit configuration" }, { status: 500 }],
    [{ status: "error", msg: 'Could not load the "Insufficient credits" template' }, { status: 500 }],
    [{ error: "Too Many Requests", message: "Please retry later" }, { status: 429 }],
    [{ error: "Unauthorized", message: "Insufficient credits" }, { status: 402 }],
  ])("preserves the failure category for HTTP 200 %o", async (body, expected) => {
    await expect(blipbirdHandlers.get_user({ userName: "test" }, contextFor(body).context)).rejects.toMatchObject(
      expected,
    );
  });
  it("allows a successful page with an empty error field", async () => {
    const page = { status: "success", tweets: [], error: null };
    const { context } = contextFor(page);
    await expect(
      blipbirdHandlers.advanced_search_tweets({ query: "test", queryType: "Latest" }, context),
    ).resolves.toEqual(page);
  });
  it("round-trips search operators and opaque cursors", async () => {
    const page = { tweets: [], has_next_page: true, next_cursor: "next==" };
    const { context, requests } = contextFor(page);
    const params = { query: "tea & coffee from:studio", queryType: "Latest", cursor: " +/=a " };
    await expect(blipbirdHandlers.advanced_search_tweets(params, context)).resolves.toEqual(page);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe("/twitter/tweet/advanced_search");
    expect(Object.fromEntries(url.searchParams)).toEqual(params);
  });
  it("preserves nested timeline data and explicit false", async () => {
    const page = { data: { tweets: [{ id: "42" }] }, next_cursor: "", has_next_page: false };
    const { context, requests } = contextFor(page);
    await expect(
      blipbirdHandlers.get_user_last_tweets({ userName: "test", includeReplies: false }, context),
    ).resolves.toEqual(page);
    const url = new URL(requests[0]!.url);
    expect(url.pathname).toBe("/twitter/user/last_tweets");
    expect(Object.fromEntries(url.searchParams)).toEqual({ userName: "test", includeReplies: "false" });
  });
  it.each([402, 429])("preserves non-JSON HTTP %i errors", async (status) => {
    const context = { apiKey: "sample-key", fetcher: async () => new Response("gateway", { status }) };
    await expect(blipbirdHandlers.get_user({ userName: "test" }, context)).rejects.toMatchObject({ status });
  });
  it("maps invalid credentials to input errors during setup only", async () => {
    const { context } = contextFor({ status: "error", code: 401, msg: "Invalid API key" });
    await expect(validateBlipbirdKey(context)).rejects.toMatchObject({ status: 400 });
    await expect(blipbirdHandlers.get_user({ userName: "test" }, context)).rejects.toMatchObject({ status: 401 });
  });
  it("separates exhausted credit from rate limits", async () => {
    const get = (status: number) => blipbirdHandlers.get_user({ userName: "test" }, contextFor({}, status).context);
    await expect(get(402)).rejects.toMatchObject({ status: 402, code: "insufficient_credit" });
    await expect(get(429)).rejects.toMatchObject({ status: 429 });
  });
});

describe("Blipbird compatibility requests", () => {
  const id = "1844674407370955161";
  const next = "opaque+/=";
  const cases: [keyof typeof blipbirdHandlers, string, Record<string, unknown>, Record<string, string>][] = [
    ["get_account_info", "/oapi/my/info", {}, {}],
    ["get_user", "/twitter/user/info", { userName: "studio" }, { userName: "studio" }],
    ["batch_get_users", "/twitter/user/batch_info_by_ids", { userIds: [id, "7"] }, { userIds: id + ",7" }],
    ["search_users", "/twitter/user/search", { query: "a & b", cursor: next }, { query: "a & b", cursor: next }],
    ["get_user_last_tweets", "/twitter/user/last_tweets", { userId: id, cursor: next }, { userId: id, cursor: next }],
    [
      "get_user_timeline",
      "/twitter/user/tweet_timeline",
      { userId: id, includeReplies: true },
      { userId: id, includeReplies: "true" },
    ],
    [
      "get_user_subscriptions",
      "/twitter/user/subscriptions",
      { userId: id, cursor: next },
      { userId: id, cursor: next },
    ],
    [
      "get_user_mentions",
      "/twitter/user/mentions",
      { userName: "studio", sinceTime: 12, untilTime: 99 },
      { userName: "studio", sinceTime: "12", untilTime: "99" },
    ],
    ["get_tweets", "/twitter/tweets", { tweetIds: [id, "8"] }, { tweet_ids: id + ",8" }],
    ["get_article", "/twitter/article", { tweetId: id }, { tweet_id: id }],
    [
      "advanced_search_tweets",
      "/twitter/tweet/advanced_search",
      { query: "from:user", queryType: "Top" },
      { query: "from:user", queryType: "Top" },
    ],
    [
      "get_tweet_replies_legacy",
      "/twitter/tweet/replies",
      { tweetId: id, sinceTime: 1 },
      { tweetId: id, sinceTime: "1" },
    ],
    [
      "get_tweet_replies",
      "/twitter/tweet/replies/v2",
      { tweetId: id, queryType: "Latest" },
      { tweetId: id, queryType: "Latest" },
    ],
    [
      "get_tweet_quotes",
      "/twitter/tweet/quotes",
      { tweetId: id, includeReplies: false },
      { tweetId: id, includeReplies: "false" },
    ],
    ["get_tweet_retweeters", "/twitter/tweet/retweeters", { tweetId: id, cursor: next }, { tweetId: id, cursor: next }],
    ["get_tweet_thread_context", "/twitter/tweet/thread_context", { tweetId: id }, { tweetId: id }],
    ["get_user_followers", "/twitter/user/followers", { userName: "studio" }, { userName: "studio" }],
    ["get_user_follower_ids", "/twitter/user/followers_ids", { userId: id }, { userId: id }],
    [
      "get_user_verified_followers",
      "/twitter/user/verifiedFollowers",
      { userId: id, cursor: next },
      { user_id: id, cursor: next },
    ],
    ["get_user_followings", "/twitter/user/followings", { userName: "studio" }, { userName: "studio" }],
    [
      "check_follow_relationship",
      "/twitter/user/check_follow_relationship",
      { sourceUserName: "a", targetUserName: "b" },
      { source_user_name: "a", target_user_name: "b" },
    ],
    [
      "get_list_tweets",
      "/twitter/list/tweets",
      { listId: id, includeReplies: false },
      { listId: id, includeReplies: "false" },
    ],
    ["get_list_timeline", "/twitter/list/tweets_timeline", { listId: id, cursor: next }, { listId: id, cursor: next }],
    ["get_list_members", "/twitter/list/members", { listId: id }, { list_id: id }],
    ["get_list_followers", "/twitter/list/followers", { listId: id }, { list_id: id }],
    ["get_community_info", "/twitter/community/info", { communityId: id }, { community_id: id }],
    ["get_community_members", "/twitter/community/members", { communityId: id }, { community_id: id }],
    ["get_community_moderators", "/twitter/community/moderators", { communityId: id }, { community_id: id }],
    [
      "get_community_tweets",
      "/twitter/community/tweets",
      { communityId: id, cursor: next },
      { community_id: id, cursor: next },
    ],
    ["get_trends", "/twitter/trends", { woeid: 1, count: 5 }, { woeid: "1", count: "5" }],
  ];
  it.each(cases)("%s sends its documented GET parameters", async (name, path, input, expected) => {
    const { context, requests } = contextFor({ status: "success" });
    await blipbirdHandlers[name](input, context);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    const url = new URL(request.url);
    expect(request.method).toBe("GET");
    expect(request.headers.get("x-api-key")).toBe("sample-key");
    expect(url.origin).toBe("https://api.blipbird.com");
    expect(url.pathname).toBe(path);
    expect(Object.fromEntries(url.searchParams)).toEqual(expected);
  });
});
