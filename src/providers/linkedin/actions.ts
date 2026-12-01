import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "linkedin";

export const linkedinOAuthScopes: string[] = ["openid", "profile", "email", "w_member_social"];

const rawObject = s.looseObject({}, { description: "The raw object returned by the LinkedIn API." });
const memberReadScopes = ["openid", "profile", "email"];
const postWriteScopes = ["w_member_social"];

const linkedInMember = s.object(
  "A normalized LinkedIn OpenID Connect member profile.",
  {
    sub: s.string("The LinkedIn subject identifier for the authenticated member."),
    name: s.string("The member's full display name."),
    givenName: s.string("The member's given name."),
    familyName: s.string("The member's family name."),
    email: s.email("The member's primary email address."),
    emailVerified: s.boolean("Whether LinkedIn reports the email address as verified."),
    locale: s.string("The member's locale."),
    picture: s.url("The member's profile picture URL."),
    raw: rawObject,
  },
  { optional: ["name", "givenName", "familyName", "email", "emailVerified", "locale", "picture"] },
);

const visibility = s.stringEnum(["PUBLIC", "CONNECTIONS", "LOGGED_IN", "CONTAINER"], {
  description: "Who can see the LinkedIn post.",
});

const memberAuthorUrn = s.string({
  minLength: 1,
  pattern: "^urn:li:person:.+",
  description: "The member author URN, such as urn:li:person:{personId}.",
});
const commentary = s.string({
  minLength: 1,
  maxLength: 3000,
  description: "The plain text commentary for the post.",
});
const postUrn = s.string({
  minLength: 1,
  description: "The raw LinkedIn post URN, such as urn:li:share:{id}.",
});

export const linkedinActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "upload_image",
    operationType: "write",
    description:
      "Upload a JPG, PNG, or GIF from a public URL for the authenticated member (20 MiB connector limit). Returns an image URN without publishing. Upload completion does not confirm processing readiness; w_member_social cannot read image status.",
    requiredScopes: postWriteScopes,
    providerPermissions: ["w_member_social"],
    inputSchema: s.requiredObject("Upload a member image from a public URL.", {
      authorUrn: s.nonEmptyString("The authenticated member URN, such as urn:li:person:{personId}.", {
        pattern: "^urn:li:person:.+",
      }),
      imageUrl: s.url(
        "Public JPG, PNG, or GIF download URL, up to 20 MiB. LinkedIn supports fewer than 36,152,320 pixels and at most 250 GIF frames.",
      ),
    }),
    outputSchema: s.requiredObject("The uploaded image, which may still be processing.", {
      imageUrn: s.string("The image URN for create_image_post or an article thumbnail."),
      uploaded: s.boolean("Whether the binary upload succeeded; this does not indicate processing readiness."),
    }),
  }),
  defineProviderAction(service, {
    name: "create_image_post",
    operationType: "write",
    description:
      "Publish a single-image LinkedIn post for the authenticated member using an uploaded image URN. The image must have finished processing. This action does not upload or poll image status.",
    requiredScopes: postWriteScopes,
    providerPermissions: ["w_member_social"],
    inputSchema: s.object(
      "Publish an uploaded image as a member post.",
      {
        authorUrn: s.nonEmptyString("The authenticated member URN, such as urn:li:person:{personId}.", {
          pattern: "^urn:li:person:.+",
        }),
        imageUrn: s.nonEmptyString("The uploaded LinkedIn image URN owned by this member.", {
          pattern: "^urn:li:image:.+",
        }),
        commentary: s.nonEmptyString("The plain text commentary for the post.", {
          maxLength: 3000,
        }),
        title: s.nonEmptyString("An optional title for the image."),
        visibility: s.stringEnum("Who can see the member image post.", ["PUBLIC", "CONNECTIONS"]),
        disableReshare: s.boolean("Whether resharing should be disabled for the post."),
      },
      { optional: ["title", "visibility", "disableReshare"] },
    ),
    outputSchema: s.requiredObject("The created LinkedIn image post identifier.", {
      postUrn: s.string("The URN of the created LinkedIn post."),
      raw: rawObject,
    }),
  }),

  defineProviderAction(service, {
    name: "get_current_member",
    operationType: "read",
    description: "Retrieve the authenticated LinkedIn member's OpenID Connect profile.",
    requiredScopes: memberReadScopes,
    providerPermissions: memberReadScopes,
    inputSchema: s.object({}, { description: "No input is required to retrieve the current LinkedIn member." }),
    outputSchema: s.actionOutput({ member: linkedInMember }, "The current LinkedIn member profile."),
  }),
  defineProviderAction(service, {
    name: "create_text_post",
    operationType: "write",
    description: "Create a text-only organic LinkedIn post for a member author.",
    requiredScopes: postWriteScopes,
    providerPermissions: postWriteScopes,
    inputSchema: s.object(
      "Request parameters for creating a text-only LinkedIn post.",
      {
        authorUrn: memberAuthorUrn,
        commentary,
        visibility,
        disableReshare: s.boolean("Whether resharing should be disabled for the post."),
      },
      { required: ["authorUrn", "commentary"], optional: ["visibility", "disableReshare"] },
    ),
    outputSchema: s.actionOutput(
      {
        postUrn: s.string("The URN of the created LinkedIn post."),
        raw: rawObject,
      },
      "The created LinkedIn post identifier.",
    ),
  }),
  defineProviderAction(service, {
    name: "delete_post",
    operationType: "destructive",
    description: "Delete a LinkedIn post by raw post URN using the Posts API.",
    requiredScopes: postWriteScopes,
    providerPermissions: postWriteScopes,
    inputSchema: s.object("Request parameters for deleting a LinkedIn post.", { postUrn }, { required: ["postUrn"] }),
    outputSchema: s.actionOutput(
      {
        postUrn: s.string("The URN of the deleted LinkedIn post."),
        deleted: s.boolean("Whether the delete request completed successfully."),
        raw: rawObject,
      },
      "The deleted LinkedIn post identifier.",
    ),
  }),
  defineProviderAction(service, {
    name: "create_article_post",
    operationType: "write",
    description: "Create a LinkedIn article or link post with explicit source URL metadata using the Posts API.",
    requiredScopes: postWriteScopes,
    providerPermissions: postWriteScopes,
    inputSchema: s.object(
      "Request parameters for creating a LinkedIn article post.",
      {
        authorUrn: memberAuthorUrn,
        commentary,
        sourceUrl: s.url("The article or link URL to attach to the post."),
        title: s.nonEmptyString("The article title to send to LinkedIn."),
        description: s.nonEmptyString("The article description to send to LinkedIn."),
        thumbnailUrn: s.nonEmptyString("The LinkedIn image URN to use as the article thumbnail."),
        visibility,
        disableReshare: s.boolean("Whether resharing should be disabled for the post."),
      },
      {
        required: ["authorUrn", "commentary", "sourceUrl"],
        optional: ["title", "description", "thumbnailUrn", "visibility", "disableReshare"],
      },
    ),
    outputSchema: s.actionOutput(
      {
        postUrn: s.string("The URN of the created LinkedIn post."),
        raw: rawObject,
      },
      "The created LinkedIn article post identifier.",
    ),
  }),
  defineProviderAction(service, {
    name: "create_reshare",
    operationType: "write",
    description: "Create a LinkedIn reshare of an existing post using the Posts API.",
    requiredScopes: postWriteScopes,
    providerPermissions: postWriteScopes,
    inputSchema: s.object(
      "Request parameters for resharing a LinkedIn post.",
      {
        authorUrn: memberAuthorUrn,
        parentPostUrn: postUrn,
        commentary,
        visibility,
        disableReshare: s.boolean("Whether resharing should be disabled for the new post."),
      },
      {
        required: ["authorUrn", "parentPostUrn"],
        optional: ["commentary", "visibility", "disableReshare"],
      },
    ),
    outputSchema: s.actionOutput(
      {
        postUrn: s.string("The URN of the created LinkedIn reshare."),
        raw: rawObject,
      },
      "The created LinkedIn reshare identifier.",
    ),
  }),
];
