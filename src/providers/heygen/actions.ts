import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "heygen";

const text = (description: string) => s.optional(s.nonEmptyString(description));
const flag = (description: string) => s.optional(s.boolean(description));
const object = (description: string) => s.looseObject(description, {});
const filters = (properties: Record<string, JsonSchema>, maximum = 100) =>
  s.requiredObject("Page and filters.", {
    limit: s.optional(s.integer("Maximum page size.", { minimum: 1, maximum })),
    token: text("Use next_token with the same filters."),
    ...properties,
  });
const page = (item: JsonSchema) =>
  s.looseRequiredObject("A page of results.", {
    data: s.array("Results on this page.", item),
    has_more: s.boolean("Continue even after an empty page when true."),
    next_token: s.nullableString("Cursor for the next request."),
  });
const ownership = s.optional(s.stringEnum("Filter by avatar ownership.", ["public", "private"]));
const groupId = s.nonEmptyString("Avatar group ID.");
const lookId = s.nonEmptyString("Look ID from list_avatar_looks.");
const templateId = s.nonEmptyString("Template ID from list_templates.");
const videoId = s.nonEmptyString("HeyGen video ID.");
const assetId = s.nonEmptyString("Uploaded asset ID.");
const folderId = s.nonEmptyString("Workspace folder ID.");
const resourceName = s.string("Resource name.");
const folder = s.looseRequiredObject("Workspace folder.", {
  folder_id: folderId,
  name: resourceName,
  parent_id: s.optional(s.nullableString("Parent folder ID.")),
  type: s.string("Folder type."),
  is_trash: s.boolean("Whether the folder is in the trash."),
});
const group = s.looseRequiredObject("Avatar group.", {
  id: groupId,
  name: resourceName,
  looks_count: s.integer("Number of looks."),
});
const look = s.looseRequiredObject("Avatar look. Use id as avatar_id.", {
  id: lookId,
  name: resourceName,
  avatar_type: s.string("Avatar type."),
  default_voice_id: s.optional(s.nullableString("Default narration voice.")),
  supported_api_engines: s.optional(s.array("Available rendering engines.", s.string("Engine name."))),
});
const asset = s.looseRequiredObject("Uploaded asset.", {
  id: assetId,
  name: resourceName,
  owner: s.string("Workspace username."),
  type: s.string("Asset type."),
  url: s.optional(s.nullableString("Asset URL.")),
});
const voiceId = s.nonEmptyString("Voice ID from list_voices.");
const key = s.optional(
  s.string("Reuse this key only to retry the same request within 24 hours.", {
    minLength: 1,
    maxLength: 255,
    pattern: "^[A-Za-z0-9_:.-]+$",
  }),
);
const media = s.oneOf(
  [
    s.requiredObject("Remote media.", {
      type: s.literal("url", { description: "URL source." }),
      url: s.url("Public media URL."),
    }),
    s.requiredObject("Uploaded media.", {
      type: s.literal("asset_id", { description: "Asset source." }),
      asset_id: assetId,
    }),
    s.requiredObject("Inline media.", {
      type: s.literal("base64", { description: "Base64 source." }),
      media_type: s.nonEmptyString("MIME type."),
      data: s.nonEmptyString("Base64 content."),
    }),
  ],
  { description: "A public URL, uploaded asset or inline file." },
);
const base = {
  idempotency_key: key,
  title: text("Video title."),
  folder_id: s.optional(s.string("Destination folder ID. Empty selects the root.")),
};
const generation = {
  ...base,
  callback_url: s.optional(s.url("Webhook URL for video results.")),
  callback_id: text("Identifier echoed in webhook events."),
  brand_glossary_id: text("Glossary for custom pronunciations."),
};
const render = {
  ...generation,
  resolution: s.optional(s.stringEnum("Output resolution.", ["720p", "1080p", "4k"])),
  aspect_ratio: s.optional(s.stringEnum("Output aspect ratio.", ["16:9", "9:16", "4:5", "5:4", "1:1", "auto"])),
  service_tier: s.optional(s.stringEnum("Rendering priority.", ["default", "fast"])),
  caption: s.optional(object("Caption file_format and style.")),
  watermark: s.optional(object("Watermark settings.")),
};
const speech = {
  ...render,
  script: text("Text to speak. Supply exactly one of script, audio_url and audio_asset_id."),
  voice_id: text("Voice for the script. An avatar can use its default voice."),
  audio_url: s.optional(s.url("Public audio URL for lip sync.")),
  audio_asset_id: text("Audio asset for lip sync."),
  voice_settings: s.optional(object("Speech speed, pitch, volume, locale and engine_settings.")),
  motion_prompt: text("Describe the desired movement."),
  expressiveness: s.optional(s.stringEnum("Facial expressiveness.", ["low", "medium", "high"])),
  fit: s.optional(s.stringEnum("Fit the subject to the frame.", ["contain", "cover"])),
  background: s.optional(object("Background type and color value, url or asset_id.")),
  remove_background: flag("Remove the original background."),
  output_format: s.optional(s.stringEnum("Video container.", ["mp4", "webm"])),
  output_upload: s.optional(
    object("Upload targets for video and optional captions and thumbnail. Each takes url and optional headers."),
  ),
};
const audioSource = [{ required: ["script"] }, { required: ["audio_url"] }, { required: ["audio_asset_id"] }];
const videoInput = s.oneOf(
  [
    s.object(
      "Animate an avatar look.",
      {
        ...speech,
        type: s.literal("avatar", { description: "Avatar mode." }),
        avatar_id: lookId,
        engine: s.optional(
          s.looseRequiredObject("Engine and model options.", {
            type: s.stringEnum("Avatar engine.", [
              "avatar_iii",
              "avatar_iv",
              "avatar_v",
              "heygen-avatar-6",
              "heygen-avatar-6-turbo",
            ]),
          }),
        ),
      },
      { oneOf: audioSource },
    ),
    s.object(
      "Animate an image. Scripts require voice_id.",
      {
        ...speech,
        type: s.literal("image", { description: "Image mode." }),
        image: media,
        engine: s.optional(
          s.looseRequiredObject("Engine and model options.", {
            type: s.stringEnum("Image engine.", ["avatar_iv", "heygen-avatar-6", "heygen-avatar-6-turbo"]),
          }),
        ),
      },
      { oneOf: audioSource, dependentRequired: { script: ["voice_id"] } },
    ),
    s.requiredObject("Compose multiple scenes.", {
      ...render,
      type: s.literal("studio", { description: "Studio mode." }),
      scenes: s.array(
        "Scenes in playback order.",
        s.oneOf(
          [
            s.requiredObject("Avatar scene.", {
              type: s.literal("avatar_video", { description: "Avatar scene type." }),
              input: s.object(
                "Avatar settings including one audio source and optional voice_id, engine and background.",
                {
                  type: s.literal("avatar", { description: "Avatar input." }),
                  avatar_id: lookId,
                  script: speech.script,
                  audio_url: speech.audio_url,
                  audio_asset_id: speech.audio_asset_id,
                },
                { oneOf: audioSource, additionalProperties: true },
              ),
            }),
            s.looseRequiredObject("Media scene with optional narration, image duration or video playback settings.", {
              type: s.stringEnum("Scene media type.", ["image", "video"]),
              source: media,
            }),
          ],
          { description: "A talking avatar or full-frame media." },
        ),
        { minItems: 1, maxItems: 50 },
      ),
    }),
    s.object(
      "Generate a cinematic avatar shot.",
      {
        ...base,
        type: s.literal("cinematic_avatar", { description: "Cinematic mode." }),
        prompt: s.nonEmptyString("Describe the shot."),
        avatar_id: s.array("One to three looks as visual references.", lookId, {
          minItems: 1,
          maxItems: 3,
        }),
        references: s.optional(s.array("Additional reference media.", media)),
        model: s.optional(s.stringEnum("Video model.", ["seedance_2", "heygen_video_1"])),
        aspect_ratio: s.optional(s.stringEnum("Output aspect ratio.", ["16:9", "9:16", "1:1"])),
        resolution: s.optional(s.stringEnum("Output resolution.", ["720p", "1080p"])),
        auto_duration: flag("Use the default duration and omit duration."),
        duration: s.optional(s.integer("Seconds, at least 5 for heygen_video_1.", { minimum: 4, maximum: 15 })),
        enhance_prompt: flag("Enhance the prompt before rendering."),
      },
      {
        not: {
          anyOf: [
            {
              required: ["auto_duration", "duration"],
              properties: { auto_duration: { const: true } },
            },
            {
              required: ["model", "duration"],
              properties: { model: { const: "heygen_video_1" }, duration: { const: 4 } },
            },
          ],
        },
      },
    ),
  ],
  { description: "Choose a video source and supply its settings." },
);
const templateInput = s.requiredObject("Render a template with named replacements.", {
  ...generation,
  template_id: templateId,
  variables: s.record(
    "Edit the variables returned by get_template, preserving names and types.",
    s.oneOf(
      [
        s.looseRequiredObject("Replace text.", {
          type: s.literal("text", { description: "Text variable." }),
          content: s.string("Replacement text.", { minLength: 1, maxLength: 10000 }),
        }),
        s.looseRequiredObject("Replace an avatar.", {
          type: s.literal("character", { description: "Character variable." }),
          avatar_id: lookId,
        }),
        s.looseRequiredObject("Replace narration.", {
          type: s.literal("voice", { description: "Voice variable." }),
          voice_id: voiceId,
          locale: text("Native locale."),
        }),
        s.looseRequiredObject(
          "Replace media. Images and videos accept fit. Videos also accept play_style and volume.",
          { type: s.stringEnum("Media variable type.", ["image", "video", "audio"]), asset: media },
        ),
      ],
      { description: "Replacement value." },
    ),
  ),
  caption: flag("Burn captions into the video."),
  subtitles: s.optional(object("Subtitle style settings. Implies captions.")),
  dimension: s.optional(
    s.requiredObject("Dimensions matching the template aspect ratio.", {
      width: s.integer("Width in pixels.", { minimum: 128, maximum: 4096, multipleOf: 2 }),
      height: s.integer("Height in pixels.", { minimum: 128, maximum: 4096, multipleOf: 2 }),
    }),
  ),
  fps: s.optional(s.withEnum(s.number("Frames per second."), [25, 30, 60])),
  scene_ids: s.optional(s.array("Ordered scene IDs. Repeats are allowed.", s.nonEmptyString("Template scene ID."))),
  reorder_music: flag("Move background tracks with scenes."),
  keep_text_vertically_centered: flag("Center replacement text vertically."),
  include_gif: flag("Include a GIF preview in the webhook."),
  enable_sharing: flag("Make the share page public. Defaults to false."),
});
const result = s.looseRequiredObject("Submitted video.", {
  video_id: videoId,
  status: s.string("Initial rendering state."),
});
const submit = {
  operationType: "write",
  outputSchema: result,
} as const;

const video = s.looseRequiredObject("Video details and render results.", {
  id: videoId,
  status: s.string("Rendering state, typically pending, processing, completed or failed."),
  video_url: s.optional(s.nullableString("Download URL when complete.")),
  video_page_url: s.optional(s.nullableString("HeyGen video page. Access depends on sharing settings.")),
  thumbnail_url: s.optional(s.nullableString("Thumbnail URL.")),
  subtitle_url: s.optional(s.nullableString("Subtitle URL.")),
  captioned_video_url: s.optional(s.nullableString("Captioned video URL.")),
  gif_url: s.optional(s.nullableString("GIF preview URL.")),
  duration: s.optional(s.nullable(s.number("Duration in seconds."))),
  failure_code: s.optional(s.nullableString("Failure code.")),
  failure_message: s.optional(s.nullableString("Reason for failure.")),
});
const folderFilter = s.optional(s.string("Filter by folder ID."));
const videoInputId = s.requiredObject("Select a video.", { video_id: videoId });
const assetInputId = s.requiredObject("Select an asset.", { asset_id: assetId });

const read = { operationType: "read" } as const;

export const heygenActions: ActionDefinition[] = [
  defineProviderAction(service, {
    ...read,
    name: "get_current_user",
    description: "Get the current user and remaining balance or credits for their billing plan.",
    inputSchema: s.requiredObject("No parameters.", {}),
    outputSchema: s.looseRequiredObject("Account and billing details.", {
      username: s.string("Workspace username."),
      email: s.nullableString("Account email."),
      billing_type: s.optional(s.nullableString("Billing model.")),
      wallet: s.optional(s.nullable(object("Wallet currency and remaining_balance."))),
      subscription: s.optional(s.nullable(object("Subscription plan and credits."))),
      usage_based: s.optional(s.nullable(object("Spending, cap and remaining_credits."))),
    }),
  }),
  defineProviderAction(service, {
    ...read,
    name: "list_avatar_groups",
    description: "List avatar groups before selecting a look.",
    inputSchema: filters({ ownership }, 50),
    outputSchema: page(group),
  }),
  defineProviderAction(service, {
    ...read,
    name: "get_avatar_group",
    description: "Read an avatar group and its training status.",
    inputSchema: s.requiredObject("Select a group.", { group_id: groupId }),
    outputSchema: group,
  }),
  defineProviderAction(service, {
    ...read,
    name: "list_avatar_looks",
    description: "Find looks to use as avatar_id in videos.",
    inputSchema: filters(
      {
        ownership,
        group_id: s.optional(groupId),
        avatar_type: s.optional(
          s.stringEnum("Filter by avatar type.", ["studio_avatar", "digital_twin", "photo_avatar"]),
        ),
      },
      50,
    ),
    outputSchema: page(look),
  }),
  defineProviderAction(service, {
    ...read,
    name: "get_avatar_look",
    description: "Check a look, its supported engines and default voice.",
    inputSchema: s.requiredObject("Select a look.", { look_id: lookId }),
    outputSchema: look,
  }),
  defineProviderAction(service, {
    ...read,
    name: "list_voices",
    description: "Find narration voices. Choose public to search the HeyGen library.",
    inputSchema: filters({
      type: s.optional(
        s.stringEnum("Defaults to private. Public pages contain up to 50 voices.", ["private", "public"]),
      ),
      language: text("Public voice language code."),
      locale: text("Native locale."),
      gender: s.optional(s.stringEnum("Voice gender.", ["male", "female"])),
      age: text("Age category."),
      tags: text("Up to 25 comma-separated tags."),
      query: text("Search public voices."),
    }),
    outputSchema: page(
      s.looseRequiredObject("Narration voice.", {
        voice_id: voiceId,
        name: resourceName,
        preview_audio_url: s.optional(s.nullableString("Audio preview URL.")),
      }),
    ),
  }),
  defineProviderAction(service, {
    ...read,
    name: "list_templates",
    description: "List templates available for API rendering.",
    inputSchema: filters({}),
    outputSchema: page(s.looseRequiredObject("Template summary.", { id: templateId, name: resourceName })),
  }),
  defineProviderAction(service, {
    ...read,
    name: "get_template",
    description: "Read template scenes and variable defaults before rendering.",
    inputSchema: s.requiredObject("Select a template.", { template_id: templateId }),
    outputSchema: s.looseRequiredObject("Template details.", {
      id: templateId,
      variables: s.optional(object("Named defaults for generate_template_video.")),
    }),
  }),
  defineProviderAction(service, {
    ...submit,
    name: "generate_video",
    asyncLifecycle: { startActionId: "heygen.generate_video", statusActionId: "heygen.get_video_status" },
    description: "Render an avatar, image, cinematic shot or multi-scene video.",
    inputSchema: videoInput,
  }),
  defineProviderAction(service, {
    ...submit,
    name: "generate_template_video",
    asyncLifecycle: { startActionId: "heygen.generate_template_video", statusActionId: "heygen.get_video_status" },
    description: "Render a video using template variables.",
    inputSchema: templateInput,
  }),
  defineProviderAction(service, {
    ...read,
    name: "get_video_status",
    description: "Check rendering progress and get video links or failure details.",
    inputSchema: videoInputId,
    outputSchema: video,
  }),
  defineProviderAction(service, {
    ...read,
    name: "list_videos",
    description: "List videos by folder or title.",
    inputSchema: filters({ folder_id: folderFilter, title: text("Part of the title.") }),
    outputSchema: page(video),
  }),
  defineProviderAction(service, {
    name: "delete_video",
    operationType: "destructive",
    description: "Delete a video by ID.",
    inputSchema: videoInputId,
    outputSchema: s.looseRequiredObject("Video deletion result.", {
      id: videoId,
      deleted: s.optional(s.boolean("Whether the video was deleted.")),
    }),
  }),
  defineProviderAction(service, {
    name: "create_folder",
    operationType: "write",
    description: "Create a workspace folder for generated videos.",
    inputSchema: s.requiredObject("New folder settings.", {
      name: s.nonEmptyString("Folder name."),
      parent_id: text("Parent folder ID. Omit for the root."),
      type: s.optional(s.stringEnum("Folder type.", ["mixed", "video", "video_translate"])),
      idempotency_key: key,
    }),
    outputSchema: folder,
  }),
  defineProviderAction(service, {
    ...read,
    name: "get_folder",
    description: "Check a folder by ID, including its trash status.",
    inputSchema: s.requiredObject("Select a folder.", { folder_id: folderId }),
    outputSchema: folder,
  }),
  defineProviderAction(service, {
    name: "upload_asset",
    operationType: "write",
    description: "Upload an image, video, audio, PDF or SRT file to HeyGen.",
    inputSchema: s.requiredObject("File to upload.", {
      file_url: s.url("Public download URL. Maximum 50 MB, or 32 MB for images."),
      filename: text("File name with extension. Defaults to the URL file name."),
      mime_type: text("Override the downloaded MIME type."),
      idempotency_key: key,
    }),
    outputSchema: s.looseRequiredObject("Uploaded file.", {
      asset_id: assetId,
      url: s.string("Asset URL."),
      mime_type: s.string("MIME type."),
      size_bytes: s.integer("File size in bytes."),
    }),
  }),
  defineProviderAction(service, {
    ...read,
    name: "list_assets",
    description: "List a workspace member's uploaded assets.",
    inputSchema: filters({
      username: text("Workspace username. Defaults to the current user."),
      folder_id: s.optional(s.string("Folder ID. An empty string selects the root.")),
    }),
    outputSchema: page(asset),
  }),
  defineProviderAction(service, {
    ...read,
    name: "get_asset",
    description: "Get an uploaded asset by ID.",
    inputSchema: assetInputId,
    outputSchema: asset,
  }),
  defineProviderAction(service, {
    name: "delete_asset",
    operationType: "destructive",
    description: "Delete an uploaded asset.",
    inputSchema: assetInputId,
    outputSchema: s.looseRequiredObject("Deleted asset.", { id: assetId }),
  }),
];
