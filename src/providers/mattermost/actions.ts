import type { ProviderActionDefinition } from "../../core/provider-definition.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "mattermost";

const emptyInputSchema = s.object("No input parameters are required.", {});
const rawResponseSchema = s.unknown("The raw Mattermost API JSON response.");
const entitySchema = s.looseObject("A Mattermost API entity object.");
const postFileActions = ["mattermost.list_post_files", "mattermost.get_file_info", "mattermost.download_file"];
const postSchema = s.looseObject(
  "A Mattermost post object. file_ids contains attachment IDs accepted by get_file_info and download_file.",
);
const idSchema = s.string("A Mattermost object ID.", { minLength: 1 });
const fileIdSchema = s.string("A Mattermost attachment ID from a post's file_ids or list_post_files.", {
  minLength: 1,
});
const fileInfoSchema = s.looseRequiredObject(
  "Mattermost attachment metadata, including image dimensions when available.",
  {
    id: fileIdSchema,
    name: s.string("The original filename."),
    mime_type: s.string("The attachment MIME type, when supplied by Mattermost."),
    size: s.nonNegativeInteger("The attachment size in bytes."),
    width: s.nonNegativeInteger("The image width in pixels, when available."),
    height: s.nonNegativeInteger("The image height in pixels, when available."),
  },
  { optional: ["mime_type", "width", "height"] },
);
const pageSchema = s.nonNegativeInteger("The zero-based page number to request.");
const perPageSchema = s.integer("The number of records to request per page.", { minimum: 1 });

export const mattermostActions: ProviderActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_post",
    operationType: "read",
    description: "Fetch a Mattermost post by ID.",
    inputSchema: s.requiredObject("The ID of the post to fetch.", { postId: idSchema }),
    outputSchema: s.requiredObject("The requested post.", { post: postSchema }),
    followUpActions: postFileActions,
  }),
  defineProviderAction(service, {
    name: "get_current_user",
    operationType: "read",
    description: "Get the Mattermost user associated with the Personal Access Token.",
    inputSchema: emptyInputSchema,
    outputSchema: s.object("Output payload for the current Mattermost user.", {
      user: entitySchema,
      raw: rawResponseSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "list_user_teams",
    operationType: "read",
    description: "List Mattermost teams visible to the current user.",
    inputSchema: emptyInputSchema,
    outputSchema: s.object("Output payload for Mattermost teams.", {
      teams: s.array("Mattermost teams returned by the API.", entitySchema),
      raw: rawResponseSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_team",
    operationType: "read",
    description: "Retrieve one Mattermost team by ID.",
    inputSchema: s.object("Input parameters for retrieving one Mattermost team.", {
      teamId: idSchema,
    }),
    outputSchema: s.object("Output payload for one Mattermost team.", {
      team: entitySchema,
      raw: rawResponseSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "list_team_channels",
    operationType: "read",
    description: "List public Mattermost channels in a team.",
    inputSchema: s.object(
      "Query parameters for listing Mattermost channels in a team.",
      {
        teamId: idSchema,
        page: pageSchema,
        perPage: perPageSchema,
      },
      { optional: ["page", "perPage"] },
    ),
    outputSchema: s.object("Output payload for Mattermost channels.", {
      channels: s.array("Mattermost channels returned by the API.", entitySchema),
      raw: rawResponseSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_channel",
    operationType: "read",
    description: "Retrieve one Mattermost channel by ID.",
    inputSchema: s.object("Input parameters for retrieving one Mattermost channel.", {
      channelId: idSchema,
    }),
    outputSchema: s.object("Output payload for one Mattermost channel.", {
      channel: entitySchema,
      raw: rawResponseSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "list_channel_posts",
    operationType: "read",
    description: "List Mattermost posts in a channel.",
    inputSchema: s.object(
      "Query parameters for listing posts in a Mattermost channel. since cannot be used with page, perPage, beforePostId, or afterPostId.",
      {
        channelId: idSchema,
        page: pageSchema,
        perPage: perPageSchema,
        since: s.nonNegativeInteger("Only return posts created after this Unix timestamp in milliseconds."),
        beforePostId: s.string("Return posts before this Mattermost post ID.", { minLength: 1 }),
        afterPostId: s.string("Return posts after this Mattermost post ID.", { minLength: 1 }),
      },
      { optional: ["page", "perPage", "since", "beforePostId", "afterPostId"] },
    ),
    outputSchema: s.object("Output payload for Mattermost channel posts.", {
      posts: s.array("Mattermost posts returned by the API in response order.", postSchema),
      order: s.array("Mattermost post IDs in response order.", idSchema),
      raw: rawResponseSchema,
    }),
    followUpActions: postFileActions,
  }),
  defineProviderAction(service, {
    name: "list_post_files",
    operationType: "read",
    description:
      "List metadata for a Mattermost post's attachments, including images. Use each file's id with download_file.",
    inputSchema: s.requiredObject("Input parameters for listing a Mattermost post's attachments.", {
      postId: idSchema,
    }),
    outputSchema: s.requiredObject("Output payload for Mattermost post attachments.", {
      files: s.array("The files attached to the post.", fileInfoSchema),
      raw: rawResponseSchema,
    }),
    followUpActions: ["mattermost.get_file_info", "mattermost.download_file"],
  }),
  defineProviderAction(service, {
    name: "get_file_info",
    operationType: "read",
    description:
      "Get a Mattermost attachment's filename, MIME type, size, and image dimensions without downloading its contents.",
    inputSchema: s.requiredObject("Input parameters for retrieving Mattermost attachment metadata.", {
      fileId: fileIdSchema,
    }),
    outputSchema: s.requiredObject("Output payload for Mattermost attachment metadata.", {
      file: fileInfoSchema,
      raw: rawResponseSchema,
    }),
    followUpActions: ["mattermost.download_file"],
  }),
  defineProviderAction(service, {
    name: "download_file",
    operationType: "read",
    description:
      "Download a Mattermost image or other attachment and return an OpenConnector download URL. Uses the connected account's access to the original file; public Mattermost file links are not required.",
    inputSchema: s.requiredObject("Input parameters for downloading a Mattermost attachment.", {
      fileId: fileIdSchema,
    }),
    outputSchema: s.requiredObject("The downloaded Mattermost attachment.", {
      fileId: fileIdSchema,
      file: s.requiredObject(
        "The attachment stored in temporary transit storage. Retrieve its bytes from downloadUrl.",
        {
          fileId: s.string("The OpenConnector transit-file ID; this is distinct from the Mattermost attachment ID."),
          downloadUrl: s.url("The OpenConnector URL for retrieving the attachment bytes."),
          name: s.string("The original filename."),
          mimeType: s.string("The downloaded MIME type."),
          sizeBytes: s.nonNegativeInteger("The downloaded file size in bytes."),
        },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "create_post",
    operationType: "write",
    description: "Create a Mattermost post in a channel.",
    inputSchema: s.object(
      "Input parameters for creating a Mattermost channel post.",
      {
        channelId: idSchema,
        message: s.string("The Markdown message body to post.", { minLength: 1 }),
        rootId: s.string("Optional root post ID for replying in a thread.", { minLength: 1 }),
        props: s.looseObject("Optional Mattermost post props object."),
      },
      { optional: ["rootId", "props"] },
    ),
    outputSchema: s.object("Output payload for a created Mattermost post.", {
      post: postSchema,
      raw: rawResponseSchema,
    }),
  }),
];
