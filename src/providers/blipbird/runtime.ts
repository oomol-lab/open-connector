import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalBoolean, optionalNumber, optionalString, requiredStringArray } from "../../core/cast.ts";
import { createJsonRequestError, requestJson } from "../http-json-runtime.ts";
import {
  ProviderRequestError,
  providerResponseError,
  requiredInputString,
  requiredInputNumber,
  providerInputError,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

export const blipbirdHandlers: ProviderActionHandlers<"blipbird", ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  get_account_info(_input, context) {
    return readBlipbird(context, "/oapi/my/info", {});
  },
  get_user(input, context) {
    return readBlipbird(context, "/twitter/user/info", { userName: requiredInputString(input.userName, "userName") });
  },
  batch_get_users(input, context) {
    return readBlipbird(context, "/twitter/user/batch_info_by_ids", {
      userIds: requiredStringArray(input.userIds, "userIds", providerInputError).join(","),
    });
  },
  search_users(input, context) {
    return readBlipbird(context, "/twitter/user/search", {
      query: requiredInputString(input.query, "query"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_last_tweets(input, context) {
    return readBlipbird(context, "/twitter/user/last_tweets", {
      userId: optionalString(input.userId),
      userName: optionalString(input.userName),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
      includeReplies: optionalBoolean(input.includeReplies),
    });
  },
  get_user_timeline(input, context) {
    return readBlipbird(context, "/twitter/user/tweet_timeline", {
      userId: requiredInputString(input.userId, "userId"),
      includeReplies: optionalBoolean(input.includeReplies),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_subscriptions(input, context) {
    return readBlipbird(context, "/twitter/user/subscriptions", {
      userId: requiredInputString(input.userId, "userId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_mentions(input, context) {
    return readBlipbird(context, "/twitter/user/mentions", {
      userName: requiredInputString(input.userName, "userName"),
      sinceTime: optionalNumber(input.sinceTime),
      untilTime: optionalNumber(input.untilTime),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_tweets(input, context) {
    return readBlipbird(context, "/twitter/tweets", {
      tweet_ids: requiredStringArray(input.tweetIds, "tweetIds", providerInputError).join(","),
    });
  },
  get_article(input, context) {
    return readBlipbird(context, "/twitter/article", { tweet_id: requiredInputString(input.tweetId, "tweetId") });
  },
  advanced_search_tweets(input, context) {
    return readBlipbird(context, "/twitter/tweet/advanced_search", {
      query: requiredInputString(input.query, "query"),
      queryType: requiredInputString(input.queryType, "queryType"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_tweet_replies_legacy(input, context) {
    return readBlipbird(context, "/twitter/tweet/replies", {
      tweetId: requiredInputString(input.tweetId, "tweetId"),
      sinceTime: optionalNumber(input.sinceTime),
      untilTime: optionalNumber(input.untilTime),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_tweet_replies(input, context) {
    return readBlipbird(context, "/twitter/tweet/replies/v2", {
      tweetId: requiredInputString(input.tweetId, "tweetId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
      queryType: optionalString(input.queryType),
    });
  },
  get_tweet_quotes(input, context) {
    return readBlipbird(context, "/twitter/tweet/quotes", {
      tweetId: requiredInputString(input.tweetId, "tweetId"),
      sinceTime: optionalNumber(input.sinceTime),
      untilTime: optionalNumber(input.untilTime),
      includeReplies: optionalBoolean(input.includeReplies),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_tweet_retweeters(input, context) {
    return readBlipbird(context, "/twitter/tweet/retweeters", {
      tweetId: requiredInputString(input.tweetId, "tweetId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_tweet_thread_context(input, context) {
    return readBlipbird(context, "/twitter/tweet/thread_context", {
      tweetId: requiredInputString(input.tweetId, "tweetId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_followers(input, context) {
    return readBlipbird(context, "/twitter/user/followers", {
      userName: requiredInputString(input.userName, "userName"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_follower_ids(input, context) {
    return readBlipbird(context, "/twitter/user/followers_ids", {
      userName: optionalString(input.userName),
      userId: optionalString(input.userId),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_verified_followers(input, context) {
    return readBlipbird(context, "/twitter/user/verifiedFollowers", {
      user_id: requiredInputString(input.userId, "userId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_user_followings(input, context) {
    return readBlipbird(context, "/twitter/user/followings", {
      userName: requiredInputString(input.userName, "userName"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  check_follow_relationship(input, context) {
    return readBlipbird(context, "/twitter/user/check_follow_relationship", {
      source_user_name: requiredInputString(input.sourceUserName, "sourceUserName"),
      target_user_name: requiredInputString(input.targetUserName, "targetUserName"),
    });
  },
  get_list_tweets(input, context) {
    return readBlipbird(context, "/twitter/list/tweets", {
      listId: requiredInputString(input.listId, "listId"),
      sinceTime: optionalNumber(input.sinceTime),
      untilTime: optionalNumber(input.untilTime),
      includeReplies: optionalBoolean(input.includeReplies),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_list_timeline(input, context) {
    return readBlipbird(context, "/twitter/list/tweets_timeline", {
      listId: requiredInputString(input.listId, "listId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_list_members(input, context) {
    return readBlipbird(context, "/twitter/list/members", {
      list_id: requiredInputString(input.listId, "listId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_list_followers(input, context) {
    return readBlipbird(context, "/twitter/list/followers", {
      list_id: requiredInputString(input.listId, "listId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_community_info(input, context) {
    return readBlipbird(context, "/twitter/community/info", {
      community_id: requiredInputString(input.communityId, "communityId"),
    });
  },
  get_community_members(input, context) {
    return readBlipbird(context, "/twitter/community/members", {
      community_id: requiredInputString(input.communityId, "communityId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_community_moderators(input, context) {
    return readBlipbird(context, "/twitter/community/moderators", {
      community_id: requiredInputString(input.communityId, "communityId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_community_tweets(input, context) {
    return readBlipbird(context, "/twitter/community/tweets", {
      community_id: requiredInputString(input.communityId, "communityId"),
      cursor: typeof input.cursor === "string" ? input.cursor : undefined,
    });
  },
  get_trends(input, context) {
    return readBlipbird(context, "/twitter/trends", {
      woeid: requiredInputNumber(input.woeid, "woeid"),
      count: optionalNumber(input.count),
    });
  },
};

/** The balance endpoint is free and can return zero for a valid key. */
export async function validateBlipbirdKey(context: ApiKeyProviderContext): Promise<CredentialValidationResult> {
  const result = await readBlipbird(context, "/oapi/my/info", {}, "validate");
  if (optionalNumber(result.recharge_credits) === undefined) {
    throw providerResponseError("Blipbird did not return an account balance.");
  }
  return { metadata: { rechargeCredits: result.recharge_credits } };
}

async function readBlipbird(
  context: ApiKeyProviderContext,
  path: string,
  query: Record<string, QueryValue>,
  phase: ProviderRequestPhase = "execute",
): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: "Blipbird" }, async (signal) => {
    const payload = await requestJson({
      providerName: "Blipbird",
      baseUrl: "https://api.blipbird.com",
      path,
      headers: { "x-api-key": context.apiKey },
      fetcher: context.fetcher,
      query,
      phase,
      signal,
      async readError(response, requestPhase) {
        const text = await response.text();
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          // Proxies can return plain text or HTML. Keep the status without exposing the page.
          body = undefined;
        }
        return createJsonRequestError("Blipbird", response.status, body, requestPhase);
      },
    });
    const result = requiredResponseRecord(payload, "Blipbird response");
    // A missing profile is reported in the response body even with HTTP 200.
    if (result.status === "error" || result.status === "failed") {
      const message = optionalString(result.msg) ?? optionalString(result.message) ?? "Blipbird lookup failed";
      const status = Number(result.code);
      if ([400, 401, 402, 403, 404, 422, 429, 500, 502, 503, 504].includes(status)) {
        throw createJsonRequestError("Blipbird", status, { message }, phase);
      }
      const reason = `${result.code ?? ""} ${message}`.replace(/[_-]/g, " ");
      if (/rate limit|too many requests/i.test(reason)) {
        throw new ProviderRequestError(429, message);
      }
      if (/insufficient (credits?|balance)|out of credits|credits? (exhausted|is not enough)/i.test(reason)) {
        throw new ProviderRequestError(402, message);
      }
      if (/invalid api ?key|api ?key (invalid|revoked|expired)|unauthorized|forbidden/i.test(reason)) {
        throw createJsonRequestError("Blipbird", 401, { message }, phase);
      }
      if (/invalid|not found/i.test(reason)) {
        throw new ProviderRequestError(400, message);
      }
      throw new ProviderRequestError(500, message);
    }
    return result;
  }).catch((error: unknown) => {
    if (error instanceof ProviderRequestError && error.status === 402) {
      throw new ProviderRequestError(402, error.message, error.details, "insufficient_credit");
    }
    throw error;
  });
}
