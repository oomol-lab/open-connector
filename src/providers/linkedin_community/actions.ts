import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
const raw = s.looseObject("The original LinkedIn response, including additional upstream fields.");
const actor = s.nonEmptyString("Member or organization URN authorized for this connection.", {
  pattern: "^urn:li:(person|organization|organizationBrand):.+",
});
const organization = s.nonEmptyString("Organization URN, such as urn:li:organization:123.", {
  pattern: "^urn:li:organization:.+",
});
const entity = s.nonEmptyString("Post, activity, or comment URN identifying the conversation.", {
  pattern: "^urn:li:(share|ugcPost|activity|comment):.+",
});
const post = s.nonEmptyString("Post URN, such as urn:li:share:123 or urn:li:ugcPost:123.", {
  pattern: "^urn:li:(share|ugcPost):.+",
});
const paging = {
  start: s.integer("Zero-based page offset; defaults to 0.", { minimum: 0 }),
  count: s.integer("Requested page size; defaults to 10. LinkedIn applies endpoint-specific limits.", { minimum: 1 }),
};
const pageOutput = s.requiredObject("A page of LinkedIn results and its next offset.", {
  items: s.array("Results in this page.", raw),
  nextStart: s.nullable(s.integer("Next offset, or null when no next page is available.")),
  raw,
});
const deleted = s.requiredObject("Deletion acknowledgement.", {
  deleted: s.boolean("Whether LinkedIn accepted the deletion."),
});
const viewContext = s.stringEnum("Read the published READER view or the author's AUTHOR view.", ["READER", "AUTHOR"]);
const timeRange = s.object(
  "Native LinkedIn time range in Unix milliseconds; boundary semantics depend on the statistics endpoint.",
  {
    start: s.integer("Start time in Unix milliseconds.", { minimum: 0 }),
    end: s.integer("End time in Unix milliseconds.", { minimum: 0 }),
  },
  { optional: ["start", "end"] },
);
const readPermissions = ["r_organization_social"];
const feedRead = ["r_organization_social_feed"];
const postWrite = ["w_organization_social", "w_member_social"];
export const linkedinCommunityActions: readonly ActionDefinition[] = [
  defineProviderAction("linkedin_community", {
    name: "get_current_member",
    operationType: "read",
    description:
      "Read the authenticated member's basic profile and app-scoped person URN. Uses Community Management r_basicprofile, not OpenID Connect.",
    inputSchema: s.requiredObject("No input is required.", {}),
    outputSchema: s.requiredObject("The authenticated member.", {
      memberUrn: s.nonEmptyString("Person URN of the authenticated member."),
      profile: raw,
    }),
    requiredScopes: ["r_basicprofile"],
  }),
  defineProviderAction("linkedin_community", {
    name: "list_organization_access",
    operationType: "read",
    description:
      "List the authenticated member's organization access records. Defaults to APPROVED relationships; use each organization URN with get_organization. A relationship does not guarantee every action is permitted.",
    inputSchema: s.object(
      "Organization access filters and pagination.",
      {
        ...paging,
        role: s.nonEmptyString("Optional LinkedIn organization role, such as ADMINISTRATOR or CONTENT_ADMIN."),
        state: s.nonEmptyString("Relationship state; defaults to APPROVED."),
      },
      { optional: ["start", "count", "role", "state"] },
    ),
    outputSchema: pageOutput,
    requiredScopes: ["rw_organization_admin"],
  }),
  defineProviderAction("linkedin_community", {
    name: "get_organization",
    operationType: "read",
    description: "Retrieve an organization by its numeric ID, subject to the connected member's access.",
    inputSchema: s.requiredObject("Organization lookup.", {
      organizationId: s.nonEmptyString("Numeric organization ID without the URN prefix.", {
        pattern: "^[0-9]+$",
      }),
    }),
    outputSchema: s.requiredObject("Organization details.", { organization: raw }),
    requiredScopes: ["rw_organization_admin"],
  }),
  defineProviderAction("linkedin_community", {
    name: "get_follower_count",
    operationType: "read",
    description: "Read an organization's total follower count using networkSizes.",
    inputSchema: s.requiredObject("Organization follower count request.", {
      organizationUrn: organization,
    }),
    outputSchema: s.requiredObject("Follower count response; firstDegreeSize contains the total.", {
      result: raw,
    }),
    requiredScopes: ["rw_organization_admin"],
  }),
  defineProviderAction("linkedin_community", {
    name: "create_post",
    operationType: "write",
    description:
      "Publish a member or organization post. Omit content for text; use content.article for links, content.media.id for an AVAILABLE image/video/document, or content.multiImage for multiple images. Supports native Posts API content and distribution fields. Organization posting requires w_organization_social; member posting requires w_member_social. Does not upload media.",
    inputSchema: s.object(
      "Create a LinkedIn post with native content options.",
      {
        authorUrn: actor,
        commentary: s.string("Post text, up to 3,000 characters; may be empty for media or reshares.", {
          maxLength: 3000,
        }),
        content: s.looseObject(
          "Native Posts API content, such as article, media, multiImage, poll, or celebration. Use get_image/get_video/get_document to await AVAILABLE before publishing media.",
        ),
        visibility: s.stringEnum(
          "Post audience; defaults to PUBLIC. LinkedIn validates audiences supported by the author.",
          ["PUBLIC", "CONNECTIONS", "LOGGED_IN", "CONTAINER"],
        ),
        distribution: s.looseObject(
          "Native Posts API distribution, including feedDistribution and targetEntities; defaults to MAIN_FEED without targeting.",
        ),
        lifecycleState: s.stringEnum("Post lifecycle state; defaults to PUBLISHED.", ["PUBLISHED"]),
        disableReshare: s.boolean("Whether to disable resharing; defaults to false."),
        reshareContext: s.looseObject("Native reshare context; parent is the original post URN."),
        adContext: s.looseObject(
          "Native sponsored-content context; requires separate Advertising product access on the same OAuth app.",
        ),
        container: s.nonEmptyString("Optional native container URN for a container-scoped post."),
      },
      {
        optional: [
          "content",
          "visibility",
          "distribution",
          "lifecycleState",
          "disableReshare",
          "reshareContext",
          "adContext",
          "container",
        ],
      },
    ),
    outputSchema: s.requiredObject("Created post identity and response.", { postUrn: post, raw }),
    requiredScopes: postWrite,
  }),
  defineProviderAction("linkedin_community", {
    name: "get_post",
    operationType: "read",
    description:
      "Read a post's content and metadata. Organization reads require r_organization_social; member reads require separately approved restricted r_member_social, which is not requested by default.",
    inputSchema: s.object("Post lookup.", { postUrn: post, viewContext }, { optional: ["viewContext"] }),
    outputSchema: s.requiredObject("Post details.", { post: raw }),
    requiredScopes: readPermissions,
  }),
  defineProviderAction("linkedin_community", {
    name: "list_posts",
    operationType: "read",
    description:
      "List posts by member or organization author. Follow nextStart even when a page is short. Member reads require restricted r_member_social and are not enabled by default.",
    inputSchema: s.object(
      "Author post filters and pagination.",
      {
        authorUrn: actor,
        ...paging,
        count: s.integer("Requested page size; defaults to 10, up to 100.", {
          minimum: 1,
          maximum: 100,
        }),
        viewContext,
        sortBy: s.stringEnum("Descending sort order; defaults to LAST_MODIFIED.", ["LAST_MODIFIED", "CREATED"]),
      },
      { optional: ["start", "count", "viewContext", "sortBy"] },
    ),
    outputSchema: pageOutput,
    requiredScopes: readPermissions,
  }),
  defineProviderAction("linkedin_community", {
    name: "delete_post",
    operationType: "destructive",
    description: "Delete a post or reshare by its original share or ugcPost URN using the current Posts API.",
    inputSchema: s.requiredObject("Post deletion request.", { postUrn: post }),
    outputSchema: deleted,
    requiredScopes: postWrite,
  }),
  defineProviderAction("linkedin_community", {
    name: "list_comments",
    operationType: "read",
    description:
      "List comments on a post or replies to a comment. Organization reads require r_organization_social_feed; member-feed reads require separately approved restricted permissions.",
    inputSchema: s.object(
      "Comment thread and pagination.",
      { entityUrn: entity, ...paging },
      { optional: ["start", "count"] },
    ),
    outputSchema: pageOutput,
    requiredScopes: feedRead,
  }),
  defineProviderAction("linkedin_community", {
    name: "create_comment",
    operationType: "write",
    description:
      "Create a top-level or nested comment as a member or organization. Set parentCommentUrn for replies while entityUrn identifies the original post/activity. Requires the actor's corresponding social_feed write permission.",
    inputSchema: s.object(
      "Comment author, thread, and message.",
      {
        actorUrn: actor,
        entityUrn: entity,
        parentCommentUrn: s.nonEmptyString("Parent comment's complete composite URN for a nested reply.", {
          pattern: "^urn:li:comment:.+",
        }),
        message: s.looseRequiredObject("Native comment message with text and optional mention attributes.", {
          text: s.nonEmptyString("Comment text."),
        }),
        content: s.array(
          "Optional native comment content entities, such as images.",
          s.looseObject("Native LinkedIn comment content entity."),
        ),
      },
      { optional: ["parentCommentUrn", "content"] },
    ),
    outputSchema: s.requiredObject("Created comment and its identifier.", {
      commentId: s.nullable(s.string("Created comment ID when returned by LinkedIn.")),
      comment: raw,
    }),
    requiredScopes: ["w_organization_social_feed", "w_member_social_feed"],
  }),
  defineProviderAction("linkedin_community", {
    name: "delete_comment",
    operationType: "destructive",
    description:
      "Delete a comment. Supply actorUrn when deleting as an organization; omission uses the authenticated member.",
    inputSchema: s.object(
      "Comment deletion request.",
      {
        entityUrn: entity,
        commentId: s.nonEmptyString("Comment ID, not the composite comment URN."),
        actorUrn: actor,
      },
      { optional: ["actorUrn"] },
    ),
    outputSchema: deleted,
    requiredScopes: ["w_organization_social_feed", "w_member_social_feed"],
  }),
  defineProviderAction("linkedin_community", {
    name: "list_reactions",
    operationType: "read",
    description:
      "List reactions on a post or comment with pagination. Organization reads require r_organization_social_feed; member-feed reads require separately approved restricted permissions.",
    inputSchema: s.object(
      "Reaction target, ordering, and pagination.",
      {
        entityUrn: entity,
        ...paging,
        sort: s.stringEnum("Reaction ordering; defaults to REVERSE_CHRONOLOGICAL.", [
          "REVERSE_CHRONOLOGICAL",
          "CHRONOLOGICAL",
          "RELEVANCE",
        ]),
      },
      { optional: ["start", "count", "sort"] },
    ),
    outputSchema: pageOutput,
    requiredScopes: feedRead,
  }),
  ...(["image", "video", "document"] as const).flatMap((kind) => {
    const mediaUrn = s.nonEmptyString(`LinkedIn ${kind} URN returned by upload_${kind}.`, {
      pattern: `^urn:li:${kind}:.+`,
    });
    return [
      defineProviderAction("linkedin_community", {
        name: `upload_${kind}`,
        operationType: "write",
        description: `Upload ${kind === "image" ? "an" : "a"} ${kind} from a public URL, including initialization${kind === "video" ? ", multipart upload, and finalization" : " and binary transfer"}. Returns a mediaUrn for get_${kind}; use its async result to wait for AVAILABLE before publishing. Does not publish a post.`,
        inputSchema: s.object(
          `URL-based ${kind} upload.`,
          {
            ownerUrn: actor,
            fileUrl: s.url(
              kind === "video"
                ? "Public video download URL, up to the API's 5 GiB upload ceiling; LinkedIn applies format and duration rules. The connector allows ten minutes for transfer."
                : kind === "document"
                  ? "Public PDF, PPT/PPTX, or DOC/DOCX download URL; at most 100 MiB and 300 pages."
                  : "Public JPG, PNG, or GIF download URL; connector limit 20 MiB. LinkedIn applies pixel and frame limits.",
            ),
            uploadOptions: s.looseObject(
              "Additional native initializeUploadRequest options, such as mediaLibraryMetadata or linkbackContext. Owner, file size, and video attachment flags are derived by the connector.",
            ),
            ...(kind === "video"
              ? {
                  captionsUrl: s.url("Optional public English SRT captions download URL; at most 20 MiB."),
                  captionMetadata: s.looseObject(
                    "Native caption upload metadata; defaults to English SRT closed captions from USER_PROVIDED.",
                  ),
                  thumbnailUrl: s.url("Optional public thumbnail download URL; at most 20 MiB."),
                }
              : {}),
          },
          {
            optional:
              kind === "video"
                ? ["uploadOptions", "captionsUrl", "captionMetadata", "thumbnailUrl"]
                : ["uploadOptions"],
          },
        ),
        outputSchema: s.requiredObject("Uploaded media handle; processing may still be pending.", {
          mediaUrn,
          uploaded: s.boolean("Whether all required upload steps succeeded; not a readiness signal."),
        }),
        asyncLifecycle: {
          startActionId: `linkedin_community.upload_${kind}`,
          statusActionId: `linkedin_community.get_${kind}`,
        },
        requiredScopes: postWrite,
      }),
      defineProviderAction("linkedin_community", {
        name: `get_${kind}`,
        operationType: "read",
        description: `Read ${kind} metadata and processing status. AVAILABLE means ready to publish; PROCESSING_FAILED is terminal. ${kind === "image" ? "Image reads require a read-capable grant; a member-only w_member_social grant cannot read image status." : "Access is checked against the media owner and this connection."}`,
        inputSchema: s.requiredObject("Media lookup.", { mediaUrn }),
        outputSchema: s.requiredObject("Media processing result and original metadata.", {
          mediaUrn,
          status: s.string(
            "Upstream media status, including WAITING_UPLOAD, PROCESSING, AVAILABLE, or PROCESSING_FAILED.",
          ),
          media: raw,
        }),
        asyncLifecycle: {
          startActionId: `linkedin_community.upload_${kind}`,
          statusActionId: `linkedin_community.get_${kind}`,
        },
        requiredScopes: kind === "image" ? ["w_organization_social"] : postWrite,
      }),
    ];
  }),
  ...(["page", "follower", "share"] as const).map((kind) =>
    defineProviderAction("linkedin_community", {
      name: `get_${kind}_statistics`,
      operationType: "read",
      description: `Read organization ${kind} statistics. Omit timeRange for lifetime aggregates; supply timeRange and granularity for time buckets.${kind === "share" ? " Share statistics cover organic activity only; optionally filter shareUrns or ugcPostUrns. Time ranges cannot be combined with individual post filters. This endpoint does not support pagination." : " LinkedIn determines available demographic breakdowns."}`,
      inputSchema: s.object(
        "Organization statistics filters.",
        {
          organizationUrn: organization,
          timeRange: kind === "follower" ? { ...timeRange, required: ["start"] } : timeRange,
          granularity: s.stringEnum(
            "Time bucket granularity; defaults to DAY when timeRange is supplied.",
            kind === "follower" ? ["DAY", "WEEK", "MONTH"] : ["DAY", "MONTH"],
          ),
          ...(kind === "share"
            ? {
                shareUrns: s.array(
                  "Optional original share URNs to filter.",
                  s.nonEmptyString("Share URN.", { pattern: "^urn:li:share:.+" }),
                  { minItems: 1 },
                ),
                ugcPostUrns: s.array(
                  "Optional original UGC post URNs to filter.",
                  s.nonEmptyString("UGC post URN.", { pattern: "^urn:li:ugcPost:.+" }),
                  { minItems: 1 },
                ),
              }
            : {}),
        },
        {
          optional:
            kind === "share" ? ["timeRange", "granularity", "shareUrns", "ugcPostUrns"] : ["timeRange", "granularity"],
          dependentRequired: { granularity: ["timeRange"] },
          ...(kind === "share"
            ? {
                not: {
                  required: ["timeRange"],
                  anyOf: [{ required: ["shareUrns"] }, { required: ["ugcPostUrns"] }],
                },
              }
            : {}),
        },
      ),
      outputSchema: s.requiredObject("Statistics response with native metric and time-bucket fields.", {
        statistics: raw,
      }),
      requiredScopes: ["rw_organization_admin"],
    }),
  ),
];
