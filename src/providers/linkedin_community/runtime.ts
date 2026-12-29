import type { ProviderRuntimeHandler } from "../provider-executors.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";

import { encodeRfc3986 } from "../../core/aws-sigv4.ts";
import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { escapeLinkedinCommentary } from "../linkedin/shared/runtime.ts";
import { ProviderRequestError, requiredInputString } from "../provider-runtime.ts";
import { page, request } from "./request.ts";

export async function currentMember(
  context: OAuthProviderContext,
): Promise<{ memberUrn: string; profile: Record<string, unknown> }> {
  const { data } = await request(context, "/v2/me");
  const id = optionalRawString(data.id);
  if (!id) throw new ProviderRequestError(502, "LinkedIn profile is missing id", undefined, "provider_error");
  return { memberUrn: `urn:li:person:${id}`, profile: data };
}

export const communityHandlers: Record<string, ProviderRuntimeHandler<OAuthProviderContext>> = {
  get_current_member: async (input, context) => {
    return currentMember(context);
  },

  list_organization_access: async (input, context) => {
    const optional = (key: string) => optionalRawString(input[key]);
    const pagination = {
      start: (input.start as number | undefined) ?? 0,
      count: (input.count as number | undefined) ?? 10,
    };
    const { data } = await request(context, "organizationAcls", {
      finder: true,
      query: {
        q: "roleAssignee",
        state: optional("state") ?? "APPROVED",
        role: optional("role"),
        ...pagination,
      },
    });
    return page(data, input);
  },

  get_organization: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    return {
      organization: (await request(context, `organizations/${encodeRfc3986(str("organizationId"))}`)).data,
    };
  },

  get_follower_count: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    return {
      result: (
        await request(context, `networkSizes/${encodeRfc3986(str("organizationUrn"))}`, {
          query: { edgeType: "COMPANY_FOLLOWED_BY_MEMBER" },
        })
      ).data,
    };
  },

  create_post: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const optional = (key: string) => optionalRawString(input[key]);
    const { data, id } = await request(context, "posts", {
      method: "POST",
      body: {
        author: str("authorUrn"),
        commentary: escapeLinkedinCommentary(optionalRawString(input.commentary) ?? ""),
        visibility: optional("visibility") ?? "PUBLIC",
        distribution: optionalRecord(input.distribution) ?? {
          feedDistribution: "MAIN_FEED",
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: optional("lifecycleState") ?? "PUBLISHED",
        isReshareDisabledByAuthor: input.disableReshare ?? false,
        content: input.content,
        reshareContext: input.reshareContext,
        adContext: input.adContext,
        container: input.container,
      },
    });
    const postUrn = id ?? optionalRawString(data.id);
    if (!postUrn)
      throw new ProviderRequestError(
        502,
        "LinkedIn create post response is missing post URN",
        undefined,
        "provider_error",
      );
    return { postUrn, raw: data };
  },

  get_post: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const optional = (key: string) => optionalRawString(input[key]);
    return {
      post: (
        await request(context, `posts/${encodeRfc3986(str("postUrn"))}`, {
          query: { viewContext: optional("viewContext") },
        })
      ).data,
    };
  },

  list_posts: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const optional = (key: string) => optionalRawString(input[key]);
    const pagination = {
      start: (input.start as number | undefined) ?? 0,
      count: (input.count as number | undefined) ?? 10,
    };
    const { data } = await request(context, "posts", {
      finder: true,
      query: {
        q: "author",
        author: str("authorUrn"),
        sortBy: optional("sortBy"),
        viewContext: optional("viewContext"),
        ...pagination,
      },
    });
    return page(data, input);
  },

  delete_post: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    await request(context, `posts/${encodeRfc3986(str("postUrn"))}`, { method: "DELETE" });
    return { deleted: true };
  },

  list_comments: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const pagination = {
      start: (input.start as number | undefined) ?? 0,
      count: (input.count as number | undefined) ?? 10,
    };
    return page(
      (
        await request(context, `socialActions/${encodeRfc3986(str("entityUrn"))}/comments`, {
          query: pagination,
        })
      ).data,
      input,
    );
  },

  create_comment: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const optional = (key: string) => optionalRawString(input[key]);
    const parent = optional("parentCommentUrn");
    const { data, id } = await request(context, `socialActions/${encodeRfc3986(parent ?? str("entityUrn"))}/comments`, {
      method: "POST",
      body: {
        actor: str("actorUrn"),
        object: str("entityUrn"),
        message: input.message,
        content: input.content,
        parentComment: parent,
      },
    });
    return { commentId: id ?? optionalRawString(data.id) ?? null, comment: data };
  },

  delete_comment: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const optional = (key: string) => optionalRawString(input[key]);
    await request(
      context,
      `socialActions/${encodeRfc3986(str("entityUrn"))}/comments/${encodeRfc3986(str("commentId"))}`,
      { method: "DELETE", query: { actor: optional("actorUrn") } },
    );
    return { deleted: true };
  },

  list_reactions: async (input, context) => {
    const str = (key: string) => requiredInputString(input[key], key);
    const optional = (key: string) => optionalRawString(input[key]);
    const pagination = {
      start: (input.start as number | undefined) ?? 0,
      count: (input.count as number | undefined) ?? 10,
    };
    return page(
      (
        await request(context, `reactions/(entity:${encodeRfc3986(str("entityUrn"))})`, {
          finder: true,
          query: { q: "entity", ...pagination },
          restli: { sort: `(value:${optional("sort") ?? "REVERSE_CHRONOLOGICAL"})` },
        })
      ).data,
      input,
    );
  },
  get_page_statistics: (input, context) => readStatistics("organizationPageStatistics", "organization", input, context),
  get_follower_statistics: (input, context) =>
    readStatistics("organizationalEntityFollowerStatistics", "organizationalEntity", input, context),
  get_share_statistics: (input, context) =>
    readStatistics("organizationalEntityShareStatistics", "organizationalEntity", input, context),
};

async function readStatistics(
  resource: string,
  queryName: string,
  input: Record<string, unknown>,
  context: OAuthProviderContext,
) {
  const str = (key: string) => requiredInputString(input[key], key);
  const optional = (key: string) => optionalRawString(input[key]);
  const range = optionalRecord(input.timeRange);
  const interval = range
    ? `(timeRange:(${[range.start === undefined ? undefined : `start:${range.start}`, range.end === undefined ? undefined : `end:${range.end}`].filter(Boolean).join(",")}),timeGranularityType:${optional("granularity") ?? "DAY"})`
    : undefined;
  const list = (value: unknown) =>
    Array.isArray(value) ? `List(${value.map((urn) => encodeRfc3986(String(urn))).join(",")})` : undefined;
  return {
    statistics: (
      await request(context, resource, {
        finder: true,
        query: {
          q: queryName,
          [queryName]: str("organizationUrn"),
        },
        restli: {
          timeIntervals: interval,
          shares: list(input.shareUrns),
          ugcPosts: list(input.ugcPostUrns),
        },
      })
    ).data,
  };
}
