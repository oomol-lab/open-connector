import type { CredentialValidationResult, ResolvedCredential } from "../../core/types.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";

import { compactObject, optionalBoolean, optionalRecord, optionalString } from "../../core/cast.ts";
import { readOAuthScopes } from "../../oauth/oauth-scopes.ts";
import { createUploadRequestInit, withUploadSource } from "../provider-files.ts";
import {
  createProviderFetch,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";
import {
  buildLinkedinRestHeaders,
  createLinkedinError,
  escapeLinkedinCommentary,
  readLinkedinResponse,
} from "./shared/runtime.ts";

export const linkedinApiBaseUrl = "https://api.linkedin.com";
const linkedinUserinfoUrl = `${linkedinApiBaseUrl}/v2/userinfo`;
const linkedinPostsUrl = `${linkedinApiBaseUrl}/rest/posts`;

type LinkedinActionHandler = (input: Record<string, unknown>, context: OAuthProviderContext) => Promise<unknown>;

export const linkedinActionHandlers: Record<string, LinkedinActionHandler> = {
  upload_image: uploadLinkedinImage,
  create_image_post: createLinkedinImagePost,
  get_current_member(_input, context) {
    return getCurrentLinkedinMember(context);
  },
  create_text_post(input, context) {
    return createLinkedinTextPost(input, context);
  },
  delete_post(input, context) {
    return deleteLinkedinPost(input, context);
  },
  create_article_post(input, context) {
    return createLinkedinArticlePost(input, context);
  },
  create_reshare(input, context) {
    return createLinkedinReshare(input, context);
  },
};

export async function validateLinkedinCredential(
  credential: Extract<ResolvedCredential, { authType: "oauth2" }>,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const member = normalizeLinkedinMember(
    await requestLinkedinJson(linkedinUserinfoUrl, credential.accessToken, fetcher, signal),
  );
  const grantedScopes = readOAuthScopes(credential.metadata.scope);

  return {
    profile: {
      accountId: member.sub,
      displayName: member.name ?? member.email ?? member.sub,
      grantedScopes,
    },
    grantedScopes,
    metadata: compactObject({
      sub: member.sub,
      name: member.name,
      email: member.email,
      picture: member.picture,
    }),
  };
}

async function getCurrentLinkedinMember(context: OAuthProviderContext): Promise<unknown> {
  return {
    member: normalizeLinkedinMember(
      await requestLinkedinJson(linkedinUserinfoUrl, context.accessToken, context.fetcher, context.signal),
    ),
  };
}

async function createLinkedinTextPost(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
  return createLinkedinPost(buildLinkedinPostBaseBody(input), context);
}

async function uploadLinkedinImage(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<{ imageUrn: string; uploaded: boolean }> {
  const owner = readLinkedinMemberAuthorUrn(input.authorUrn);
  return runProviderRequest({ label: "LinkedIn image upload", signal: context.signal }, async (signal) => {
    return withUploadSource(
      { url: requiredInputString(input.imageUrl, "imageUrl"), fieldName: "imageUrl" },
      { fetcher: context.fetcher, transitFiles: context.transitFiles, signal },
      async (source) => {
        if (source.size === 0) {
          throw providerInputError("imageUrl returned an empty file");
        }
        const response = await context.fetcher("https://api.linkedin.com/rest/images?action=initializeUpload", {
          method: "POST",
          headers: buildLinkedinRestHeaders(context.accessToken),
          body: JSON.stringify({ initializeUploadRequest: { owner } }),
          signal,
        });
        const payload = await readLinkedinResponse(response);
        if (!response.ok) throw createLinkedinError(response.status, payload);
        const value = requiredResponseRecord(optionalRecord(payload)?.value, "LinkedIn image upload");
        const imageUrn = optionalString(value.image);
        const uploadUrl = optionalString(value.uploadUrl);
        if (!imageUrn?.startsWith("urn:li:image:") || !uploadUrl) {
          throw providerResponseError("LinkedIn image upload response is missing image URN or upload URL");
        }
        const target = new URL(uploadUrl);
        if (
          target.protocol !== "https:" ||
          target.hostname !== "www.linkedin.com" ||
          target.port ||
          target.username ||
          target.password ||
          !target.pathname.startsWith("/dms-uploads/")
        ) {
          throw providerResponseError("LinkedIn returned an unsupported image upload URL");
        }
        const upload = await createProviderFetch({ fetch: context.fetcher })(
          target.toString(),
          createUploadRequestInit(
            {
              method: "PUT",
              headers: {
                "authorization": `Bearer ${context.accessToken}`,
                "content-type": "application/octet-stream",
              },
              redirect: "manual",
              signal,
            },
            source.body,
            source.size,
          ),
        );
        if (upload.status >= 300 && upload.status < 400) {
          await upload.body?.cancel();
          throw providerResponseError("LinkedIn image upload returned an unexpected redirect");
        }
        if (!upload.ok) throw createLinkedinError(upload.status, await readLinkedinResponse(upload));
        await upload.body?.cancel();
        return { imageUrn, uploaded: true };
      },
    );
  });
}

async function createLinkedinImagePost(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<{ postUrn: string; raw: Record<string, unknown> }> {
  return createLinkedinPost(
    {
      ...buildLinkedinPostBaseBody(input),
      content: {
        media: {
          id: requiredInputString(input.imageUrn, "imageUrn"),
          title: optionalString(input.title),
        },
      },
    },
    context,
  );
}

async function deleteLinkedinPost(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
  const postUrn = requiredInputString(input.postUrn, "postUrn");
  const response = await context.fetcher(`${linkedinPostsUrl}/${encodeURIComponent(postUrn)}`, {
    method: "DELETE",
    headers: buildLinkedinRestHeaders(context.accessToken, { "x-restli-method": "DELETE" }),
    signal: context.signal,
  });
  const payload = await readLinkedinResponse(response);
  if (!response.ok) {
    throw createLinkedinError(response.status, payload);
  }
  return {
    postUrn,
    deleted: true,
    raw: optionalRecord(payload) ?? {},
  };
}

async function createLinkedinArticlePost(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<unknown> {
  const article: Record<string, unknown> = {
    source: requiredInputString(input.sourceUrl, "sourceUrl"),
  };
  const title = optionalString(input.title);
  const description = optionalString(input.description);
  const thumbnailUrn = optionalString(input.thumbnailUrn);
  if (title) {
    article.title = title;
  }
  if (description) {
    article.description = description;
  }
  if (thumbnailUrn) {
    article.thumbnail = thumbnailUrn;
  }

  return createLinkedinPost(
    {
      ...buildLinkedinPostBaseBody(input),
      content: {
        article,
      },
    },
    context,
  );
}

async function createLinkedinReshare(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
  return createLinkedinPost(
    {
      author: readLinkedinMemberAuthorUrn(input.authorUrn),
      commentary: escapeLinkedinCommentary(optionalString(input.commentary) ?? ""),
      visibility: optionalString(input.visibility) ?? "PUBLIC",
      distribution: buildLinkedinMainFeedDistribution(),
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: input.disableReshare === true,
      reshareContext: {
        parent: requiredInputString(input.parentPostUrn, "parentPostUrn"),
      },
    },
    context,
  );
}

async function createLinkedinPost(
  body: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<{ postUrn: string; raw: Record<string, unknown> }> {
  return runProviderRequest({ label: "LinkedIn post", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(linkedinPostsUrl, {
      method: "POST",
      headers: buildLinkedinRestHeaders(context.accessToken),
      body: JSON.stringify(body),
      signal,
    });
    const payload = await readLinkedinResponse(response);
    if (!response.ok) {
      throw createLinkedinError(response.status, payload);
    }

    const postUrn = response.headers.get("x-restli-id") ?? optionalString(optionalRecord(payload)?.id);
    if (!postUrn) {
      throw new ProviderRequestError(502, "LinkedIn create post response is missing post URN");
    }

    return {
      postUrn,
      raw: optionalRecord(payload) ?? {},
    };
  });
}

function buildLinkedinPostBaseBody(input: Record<string, unknown>): Record<string, unknown> {
  return {
    author: readLinkedinMemberAuthorUrn(input.authorUrn),
    commentary: escapeLinkedinCommentary(requiredInputString(input.commentary, "commentary")),
    visibility: optionalString(input.visibility) ?? "PUBLIC",
    distribution: buildLinkedinMainFeedDistribution(),
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: input.disableReshare === true,
  };
}

function readLinkedinMemberAuthorUrn(value: unknown): string {
  const authorUrn = requiredInputString(value, "authorUrn");
  if (!authorUrn.startsWith("urn:li:person:")) {
    throw new ProviderRequestError(400, "authorUrn must be a LinkedIn member URN supported by Share on LinkedIn");
  }
  return authorUrn;
}

function buildLinkedinMainFeedDistribution(): Record<string, unknown> {
  return {
    feedDistribution: "MAIN_FEED",
    targetEntities: [],
    thirdPartyDistributionChannels: [],
  };
}

async function requestLinkedinJson(
  url: string,
  accessToken: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const response = await fetcher(url, {
    method: "GET",
    headers: buildLinkedinRestHeaders(accessToken, headers),
    signal,
  });
  const payload = await readLinkedinResponse(response);
  if (!response.ok) {
    throw createLinkedinError(response.status, payload);
  }
  return payload;
}

function normalizeLinkedinMember(value: unknown): {
  sub: string;
  name?: string;
  givenName?: string;
  familyName?: string;
  email?: string;
  emailVerified?: boolean;
  locale?: string;
  picture?: string;
  raw: Record<string, unknown>;
} {
  const record = optionalRecord(value);
  const sub = optionalString(record?.sub);
  if (!sub) {
    throw new ProviderRequestError(502, "LinkedIn userinfo response is missing sub");
  }
  return {
    sub,
    ...compactObject({
      name: optionalString(record?.name),
      givenName: optionalString(record?.given_name),
      familyName: optionalString(record?.family_name),
      email: optionalString(record?.email),
      emailVerified: optionalBoolean(record?.email_verified),
      locale: optionalString(record?.locale),
      picture: optionalString(record?.picture),
    }),
    raw: record ?? {},
  };
}
