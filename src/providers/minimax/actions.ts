import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";
import { minimaxTextModels } from "./text-models.ts";

const service = "minimax";

const trimmedNonEmptyString = (description: string) => s.string({ description, minLength: 1, pattern: "\\S" });

const optionalTrimmedString = (description: string) => s.string(description);

const modelIdInputSchema = s.object("Input parameters for retrieving a MiniMax model.", {
  modelId: trimmedNonEmptyString("MiniMax model identifier to retrieve."),
});

const modelSchema = s.looseRequiredObject(
  "OpenAI-compatible MiniMax model object.",
  {
    id: s.string("MiniMax model identifier."),
    object: s.string("Object type returned by MiniMax, usually model."),
    created: s.integer("Unix timestamp when MiniMax created the model."),
    owned_by: s.string("Organization that owns the model."),
  },
  { optional: ["object", "created", "owned_by"] },
);

const responseInputMessageSchema = s.object(
  "MiniMax Responses API message input item with text content.",
  {
    type: s.literal("message", { description: "Message item type. Omit it or set it to message." }),
    role: s.stringEnum("Message role.", ["user", "assistant", "system", "developer", "tool"]),
    content: trimmedNonEmptyString("Text content for the message."),
  },
  { optional: ["type"] },
);

const responseFunctionCallInputSchema = s.object("MiniMax Responses API function call input item.", {
  type: s.literal("function_call", { description: "Function call item type." }),
  call_id: trimmedNonEmptyString("Tool call identifier."),
  name: trimmedNonEmptyString("Function name."),
  arguments: trimmedNonEmptyString("Function arguments encoded as a JSON string."),
});

const responseFunctionCallOutputInputSchema = s.object("MiniMax Responses API function call output input item.", {
  type: s.literal("function_call_output", { description: "Function call output item type." }),
  call_id: trimmedNonEmptyString("Tool call identifier."),
  output: trimmedNonEmptyString("Tool output text."),
});

const responseReasoningSummarySchema = s.object("MiniMax reasoning summary text item.", {
  type: s.literal("summary_text", { description: "Reasoning summary item type." }),
  text: trimmedNonEmptyString("Reasoning summary text."),
});

const responseReasoningInputSchema = s.object("MiniMax Responses API reasoning input item.", {
  type: s.literal("reasoning", { description: "Reasoning input item type." }),
  summary: s.array("Reasoning summary items to include in conversation history.", responseReasoningSummarySchema, {
    minItems: 1,
  }),
});

const responseInputSchema = s.anyOf("MiniMax Responses API text or conversation input.", [
  trimmedNonEmptyString("Simple text input for MiniMax."),
  s.array(
    "Conversation history items to send to MiniMax.",
    s.anyOf("Supported MiniMax Responses API conversation item.", [
      responseInputMessageSchema,
      responseFunctionCallInputSchema,
      responseFunctionCallOutputInputSchema,
      responseReasoningInputSchema,
    ]),
    { minItems: 1 },
  ),
]);

const responseReasoningSchema = s.object(
  "MiniMax reasoning control. Flash and M4 default to max; MiniMax-M3 defaults to none when omitted.",
  {
    effort: s.stringEnum(
      "Flash and M4 support low, medium, high, xhigh, and max. minimal and none are retained for older models and rejected for Flash and M4.",
      ["minimal", "low", "medium", "high", "none", "xhigh", "max"],
    ),
  },
  { optional: ["effort"] },
);

const responseTextSchema = s.object(
  "MiniMax output text format control.",
  {
    format: s.object(
      "MiniMax response text format.",
      {
        type: s.literal("text", { description: "Plain text output format." }),
      },
      { optional: ["type"] },
    ),
  },
  { optional: ["format"] },
);

const responseToolSchema = s.object(
  "MiniMax Responses API function tool definition.",
  {
    type: s.literal("function", { description: "Tool type. MiniMax currently supports function tools." }),
    name: trimmedNonEmptyString("Function tool name."),
    description: optionalTrimmedString("Human-readable function tool description."),
    parameters: s.unknownObject("JSON Schema parameters for the function tool."),
  },
  { optional: ["description", "parameters"] },
);

const createResponseInputSchema = s.object(
  "Request body for creating a non-streaming MiniMax response.",
  {
    model: s.string(
      "MiniMax text model: MiniMax-M3.1-Flash (default), MiniMax-M4, or MiniMax-M3. Explicit model IDs are preserved.",
      {
        minLength: 1,
        pattern: "\\S",
        default: minimaxTextModels[0],
      },
    ),
    input: responseInputSchema,
    instructions: optionalTrimmedString("System instructions for the response."),
    max_output_tokens: s.integer("Maximum output token count.", { minimum: 1 }),
    temperature: s.number("Sampling temperature in the official range [0, 1].", {
      minimum: 0,
      maximum: 1,
    }),
    top_p: s.number("Nucleus sampling value in the official range [0, 1].", {
      minimum: 0,
      maximum: 1,
    }),
    service_tier: s.stringEnum("MiniMax service tier for request admission. Not supported by Flash.", [
      "standard",
      "priority",
    ]),
    tools: s.array("Function tools available to MiniMax.", responseToolSchema, { minItems: 1 }),
    tool_choice: s.stringEnum("Tool selection strategy.", ["none", "auto"]),
    metadata: s.record("String metadata to attach to the MiniMax request.", s.string("Metadata value.")),
    prompt_cache_key: optionalTrimmedString("Prompt cache routing identifier."),
    stream: s.literal(false, { description: "Set to false for the non-streaming connector action." }),
    text: responseTextSchema,
    reasoning: responseReasoningSchema,
  },
  {
    optional: [
      "model",
      "instructions",
      "max_output_tokens",
      "temperature",
      "top_p",
      "service_tier",
      "tools",
      "tool_choice",
      "metadata",
      "prompt_cache_key",
      "stream",
      "text",
      "reasoning",
    ],
  },
);

const estimateInputTokensInputSchema = s.object(
  "Request body for estimating MiniMax response input tokens.",
  {
    model: s.string(
      "MiniMax text model to estimate against. Defaults to MiniMax-M3.1-Flash; explicit IDs are preserved.",
      {
        minLength: 1,
        pattern: "\\S",
        default: minimaxTextModels[0],
      },
    ),
    input: responseInputSchema,
    instructions: optionalTrimmedString("System instructions included in the estimate."),
    tools: s.array("Function tools included in the estimate.", responseToolSchema, { minItems: 1 }),
    tool_choice: s.stringEnum("Tool selection strategy.", ["none", "auto"]),
    text: responseTextSchema,
    reasoning: responseReasoningSchema,
  },
  { optional: ["model", "instructions", "tools", "tool_choice", "text", "reasoning"] },
);

const usageSchema = s.unknownObject("MiniMax usage object with token counts and details.");

const minimaxErrorSchema = s.looseRequiredObject(
  "MiniMax response error object.",
  {
    code: s.string("MiniMax error code."),
    message: s.string("Human-readable MiniMax error message."),
  },
  { optional: ["code", "message"] },
);

const incompleteDetailsSchema = s.looseRequiredObject(
  "MiniMax incomplete response details.",
  {
    reason: s.string("Reason MiniMax marked the response incomplete."),
  },
  { optional: ["reason"] },
);

const outputItemSchema = s.unknownObject("MiniMax Responses API output item.");

const createResponseOutputSchema = s.looseRequiredObject(
  "MiniMax response object.",
  {
    id: s.string("MiniMax response identifier."),
    object: s.string("Object type returned by MiniMax, usually response."),
    created_at: s.integer("Response creation time as Unix seconds."),
    model: s.string("MiniMax model that processed the request."),
    status: s.stringEnum("MiniMax response status.", ["completed", "incomplete", "failed"]),
    output: s.array("MiniMax response output items.", outputItemSchema),
    output_text: s.nullableString("Concatenated response text returned by MiniMax."),
    usage: usageSchema,
    error: s.nullable(minimaxErrorSchema),
    incomplete_details: s.nullable(incompleteDetailsSchema),
    parallel_tool_calls: s.boolean("Whether MiniMax can run tool calls in parallel."),
    store: s.boolean("Whether MiniMax stored the response."),
    truncation: s.string("MiniMax truncation mode used for the response."),
  },
  {
    optional: ["output_text", "usage", "error", "incomplete_details", "parallel_tool_calls", "store", "truncation"],
  },
);

const h3VideoModel = "MiniMax-H3";
const videoGenerationV2Statuses = ["queued", "running", "succeeded", "failed", "cancelled", "expired"];

const textToVideoModels = ["MiniMax-Hailuo-2.3", "MiniMax-Hailuo-02", "T2V-01-Director", "T2V-01"];

const imageToVideoModels = [
  "MiniMax-Hailuo-2.3",
  "MiniMax-Hailuo-2.3-Fast",
  "MiniMax-Hailuo-02",
  "I2V-01-Director",
  "I2V-01-live",
  "I2V-01",
];

const textToAudioModels = [
  "speech-2.8-hd",
  "speech-2.8-turbo",
  "speech-2.6-hd",
  "speech-2.6-turbo",
  "speech-02-hd",
  "speech-02-turbo",
  "speech-01-hd",
  "speech-01-turbo",
];

const textToAudioLanguageBoosts = [
  "Chinese",
  "Chinese,Yue",
  "English",
  "Arabic",
  "Russian",
  "Spanish",
  "French",
  "Portuguese",
  "German",
  "Turkish",
  "Dutch",
  "Ukrainian",
  "Vietnamese",
  "Indonesian",
  "Japanese",
  "Italian",
  "Korean",
  "Thai",
  "Polish",
  "Romanian",
  "Greek",
  "Czech",
  "Finnish",
  "Hindi",
  "Bulgarian",
  "Danish",
  "Hebrew",
  "Malay",
  "Persian",
  "Slovak",
  "Swedish",
  "Croatian",
  "Filipino",
  "Hungarian",
  "Norwegian",
  "Slovenian",
  "Catalan",
  "Nynorsk",
  "Tamil",
  "Afrikaans",
  "auto",
];

const textToVideoModelSchema = s.stringEnum(textToVideoModels, {
  description: "MiniMax text-to-video model to invoke, for example MiniMax-Hailuo-2.3.",
  default: "MiniMax-Hailuo-2.3",
});

const imageToVideoModelSchema = s.stringEnum(imageToVideoModels, {
  description: "MiniMax image-to-video model to invoke, for example MiniMax-Hailuo-2.3.",
  default: "MiniMax-Hailuo-2.3",
});

const videoDurationSchema = s.anyOf([s.literal(6), s.literal(10)], {
  description: "Length of the generated video in seconds. Model and resolution determine whether 6 or 10 is valid.",
  default: 6,
});
const textToVideoResolutionSchema = s.stringEnum(
  "Resolution of the generated text-to-video result. Supported values depend on the model and duration.",
  ["720P", "768P", "1080P"],
);
const imageToVideoResolutionSchema = s.stringEnum(
  "Resolution of the generated image-to-video result. Supported values depend on the model and duration.",
  ["512P", "720P", "768P", "1080P"],
);
const videoPromptOptimizerSchema = s.boolean("Whether MiniMax may rewrite the prompt to improve the result.");
const videoFastPretreatmentSchema = s.boolean("Whether MiniMax applies fast pre-processing to speed up generation.");
const videoCallbackUrlSchema = s.url("URL MiniMax calls with asynchronous task status updates.");

const videoGenerationV2TextContentSchema = s.object("MiniMax H3 text content item.", {
  type: s.literal("text", { description: "Text content item type." }),
  text: s.string({ description: "Text prompt content.", minLength: 1, maxLength: 7000, pattern: "\\S" }),
});

const videoGenerationV2ContentSchema = s.anyOf("MiniMax H3 video generation content item.", [
  videoGenerationV2TextContentSchema,
  s.object(
    "MiniMax H3 image content item.",
    {
      type: s.literal("image_url", { description: "Image content item type." }),
      image_url: s.object("Image input location.", {
        url: trimmedNonEmptyString("Public URL, MiniMax file URI, or image data URI."),
      }),
      role: s.stringEnum("Image purpose in the generated video.", ["first_frame", "last_frame", "reference_image"]),
    },
    { optional: ["role"] },
  ),
  s.object("MiniMax H3 reference video content item.", {
    type: s.literal("video_url", { description: "Video content item type." }),
    video_url: s.object("Reference video location.", {
      url: trimmedNonEmptyString("Public URL, MiniMax file URI, or video data URI."),
    }),
    role: s.literal("reference_video", { description: "Reference video content role." }),
  }),
  s.object("MiniMax H3 reference audio content item.", {
    type: s.literal("audio_url", { description: "Audio content item type." }),
    audio_url: s.object("Reference audio location.", {
      url: trimmedNonEmptyString("Public URL, MiniMax file URI, or audio data URI."),
    }),
    role: s.literal("reference_audio", { description: "Reference audio content role." }),
  }),
]);

const videoGenerationV2InputSchema = s.object(
  "Request body for creating a MiniMax H3 video generation task.",
  {
    model: s.literal(h3VideoModel, { description: "MiniMax H3 video generation model." }),
    content: {
      ...s.array("Ordered text, image, video, or audio content for generation.", videoGenerationV2ContentSchema, {
        minItems: 1,
      }),
      contains: videoGenerationV2TextContentSchema,
    },
    resolution: s.stringEnum(["768P", "2K"], { description: "Generated video resolution.", default: "2K" }),
    duration: s.integer("Generated video duration in seconds.", { minimum: 4, maximum: 15 }),
    ratio: s.stringEnum(["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"], {
      description:
        "Generated video aspect ratio. Text-only generation requires an explicit non-adaptive ratio; media-guided generation defaults to adaptive when omitted.",
    }),
    callback_url: videoCallbackUrlSchema,
    aigc_watermark: s.boolean("Whether to add an AIGC watermark to the generated video."),
  },
  {
    optional: ["ratio", "callback_url", "aigc_watermark"],
    allOf: [
      {
        if: {
          not: {
            required: ["content"],
            properties: {
              content: {
                type: "array",
                contains: {
                  type: "object",
                  required: ["type"],
                  properties: { type: { enum: ["image_url", "video_url", "audio_url"] } },
                },
              },
            },
          },
        },
        then: {
          required: ["ratio"],
          properties: {
            ratio: { enum: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] },
          },
        },
      },
    ],
  },
);

const textToVideoInputSchema = s.object(
  "Request body for creating a MiniMax text-to-video generation task.",
  {
    model: textToVideoModelSchema,
    prompt: trimmedNonEmptyString("Text description of the video to generate."),
    prompt_optimizer: videoPromptOptimizerSchema,
    fast_pretreatment: videoFastPretreatmentSchema,
    duration: videoDurationSchema,
    resolution: textToVideoResolutionSchema,
    callback_url: videoCallbackUrlSchema,
  },
  { optional: ["prompt_optimizer", "fast_pretreatment", "duration", "resolution", "callback_url"] },
);

const imageToVideoInputSchema = s.object(
  "Request body for creating a MiniMax image-to-video generation task from a first frame image.",
  {
    model: imageToVideoModelSchema,
    first_frame_image: trimmedNonEmptyString("First frame image as a public HTTPS URL or a data URI base64 string."),
    prompt: optionalTrimmedString("Text description that guides the generated video."),
    prompt_optimizer: videoPromptOptimizerSchema,
    fast_pretreatment: videoFastPretreatmentSchema,
    duration: videoDurationSchema,
    resolution: imageToVideoResolutionSchema,
    callback_url: videoCallbackUrlSchema,
  },
  { optional: ["prompt", "prompt_optimizer", "fast_pretreatment", "duration", "resolution", "callback_url"] },
);

const queryVideoGenerationInputSchema = s.object("Input parameters for querying a MiniMax video generation task.", {
  task_id: trimmedNonEmptyString("Identifier of the MiniMax video generation task to query."),
});

const listVideoGenerationV2InputSchema = s.object(
  "Input parameters for listing MiniMax H3 video generation tasks.",
  {
    page_num: s.integer("Page number to retrieve.", { minimum: 1 }),
    page_size: s.integer("Number of tasks to retrieve per page.", { minimum: 1 }),
    filter: s.object(
      "Optional MiniMax H3 video task filters.",
      {
        status: s.stringEnum("Task status filter.", videoGenerationV2Statuses),
        task_ids: s.array("Task identifiers to include.", trimmedNonEmptyString("Task identifier."), { minItems: 1 }),
        model: s.literal(h3VideoModel, { description: "MiniMax H3 video generation model." }),
        task_type: optionalTrimmedString("Task type filter."),
      },
      { optional: ["status", "task_ids", "model", "task_type"] },
    ),
  },
  { optional: ["page_num", "page_size", "filter"] },
);

const downloadVideoInputSchema = s.object("Input parameters for retrieving a generated MiniMax video file.", {
  file_id: trimmedNonEmptyString("Identifier of the generated video file to retrieve."),
});

const textToAudioVoiceSettingSchema = s.looseObject("MiniMax voice settings.", {
  voice_id: s.string(
    "Identifier of the system, cloned, or generated voice to speak with. Required unless timbre_weights mixes voices.",
  ),
  speed: s.number("Speech speed where higher values speak faster. MiniMax defaults to 1.", {
    minimum: 0.5,
    maximum: 2,
  }),
  vol: s.number("Speech volume where higher values are louder. MiniMax defaults to 1.", {
    exclusiveMinimum: 0,
    maximum: 10,
  }),
  pitch: s.integer("Speech pitch offset where 0 keeps the original pitch.", { minimum: -12, maximum: 12 }),
  emotion: s.stringEnum("Emotion of the synthesized speech. MiniMax picks one from the text when omitted.", [
    "happy",
    "sad",
    "angry",
    "fearful",
    "disgusted",
    "surprised",
    "calm",
    "fluent",
    "whisper",
  ]),
  text_normalization: s.boolean(
    "Whether to normalize Chinese and English text, which reads digits better at the cost of latency.",
  ),
  latex_read: s.boolean(
    "Whether to read LaTeX formulas wrapped in double dollar signs. Chinese only, and it forces language_boost to Chinese.",
  ),
});

const textToAudioAudioSettingSchema = s.looseObject("MiniMax audio settings.", {
  sample_rate: s.anyOf(
    [s.literal(8000), s.literal(16000), s.literal(22050), s.literal(24000), s.literal(32000), s.literal(44100)],
    {
      description: "Sample rate of the generated audio in hertz. MiniMax defaults to 32000.",
    },
  ),
  bitrate: s.anyOf([s.literal(32000), s.literal(64000), s.literal(128000), s.literal(256000)], {
    description: "Bitrate of the generated audio, applied to mp3 output only. MiniMax defaults to 128000.",
  }),
  format: s.stringEnum(
    "Format of the generated audio. MiniMax defaults to mp3, pcmu_raw and pcmu_wav are G.711 mu-law, and opus is Ogg/Opus.",
    ["mp3", "pcm", "flac", "wav", "pcmu_raw", "pcmu_wav", "opus"],
  ),
  channel: s.anyOf([s.literal(1), s.literal(2)], {
    description: "Number of audio channels where 1 is mono and 2 is stereo. MiniMax defaults to 1.",
  }),
});

const textToAudioPronunciationDictSchema = s.looseObject("MiniMax pronunciation overrides.", {
  tone: s.stringArray(
    "Pronunciation rules written as original/replacement, for example omg/oh my god. Replacements accept plain text, parenthesized pinyin with tone digits, parenthesized IPA, or Japanese kana.",
    { itemDescription: "One original/replacement pronunciation rule." },
  ),
});

const textToAudioVoiceModifySchema = s.looseObject(
  "MiniMax voice effect settings. Non-streaming synthesis supports mp3, wav, and flac output.",
  {
    pitch: s.integer("Voice depth where -100 is deepest and 100 is brightest.", { minimum: -100, maximum: 100 }),
    intensity: s.integer("Voice intensity where -100 is strongest and 100 is softest.", {
      minimum: -100,
      maximum: 100,
    }),
    timbre: s.integer("Voice timbre where -100 is fullest and 100 is crispest.", { minimum: -100, maximum: 100 }),
    sound_effects: s.stringEnum("Sound effect to apply. Only one effect can be active at a time.", [
      "spacious_echo",
      "auditorium_echo",
      "lofi_telephone",
      "robotic",
    ]),
  },
);

const textToAudioTimbreWeightSchema = s.object("One voice and its weight in the mixed timbre.", {
  voice_id: trimmedNonEmptyString("Identifier of the voice to mix."),
  weight: s.integer("Weight of this voice, where a higher value sounds more like it.", { minimum: 1, maximum: 100 }),
});

const textToAudioInputSchema = s.object(
  "Request body for MiniMax text-to-audio synthesis.",
  {
    model: s.stringEnum("MiniMax speech model to invoke.", textToAudioModels),
    text: s.string({
      description: "Text to synthesize into audio. Must be shorter than 10,000 characters.",
      minLength: 1,
      maxLength: 9999,
      pattern: "\\S",
    }),
    stream: s.literal(false, { description: "Set to false for the non-streaming connector action." }),
    language_boost: s.stringEnum(
      "Language or dialect hint that improves pronunciation. Set auto to let MiniMax detect it.",
      textToAudioLanguageBoosts,
    ),
    output_format: s.stringEnum(
      "How MiniMax delivers the audio. url returns a download link valid for 24 hours, while hex, the MiniMax default, inlines hex-encoded audio, so prefer url for long text.",
      ["url", "hex"],
    ),
    voice_setting: textToAudioVoiceSettingSchema,
    timbre_weights: s.array(
      "Voices to blend into one mixed timbre. Leave voice_setting.voice_id empty when mixing voices.",
      textToAudioTimbreWeightSchema,
      { minItems: 1, maxItems: 4 },
    ),
    pronunciation_dict: textToAudioPronunciationDictSchema,
    audio_setting: textToAudioAudioSettingSchema,
    voice_modify: textToAudioVoiceModifySchema,
    subtitle_enable: s.boolean("Whether MiniMax also generates a subtitle file and returns its download link."),
    subtitle_type: s.stringEnum("Granularity of the generated subtitle timestamps. MiniMax defaults to sentence.", [
      "sentence",
      "word",
    ]),
  },
  {
    optional: [
      "stream",
      "language_boost",
      "output_format",
      "voice_setting",
      "timbre_weights",
      "pronunciation_dict",
      "audio_setting",
      "voice_modify",
      "subtitle_enable",
      "subtitle_type",
    ],
  },
);

const minimaxBaseRespSchema = s.looseRequiredObject(
  "MiniMax base response wrapper.",
  {
    status_code: s.integer("MiniMax status code where 0 indicates success."),
    status_msg: s.string("Human-readable MiniMax status message."),
  },
  { optional: ["status_code", "status_msg"] },
);

const videoTaskCreatedOutputSchema = s.looseRequiredObject(
  "MiniMax asynchronous video generation task creation response.",
  {
    task_id: s.string("Identifier of the asynchronous MiniMax video generation task."),
    base_resp: minimaxBaseRespSchema,
  },
  { optional: ["task_id", "base_resp"] },
);

const videoTaskStatusOutputSchema = s.looseRequiredObject(
  "MiniMax video generation task status response.",
  {
    task_id: s.string("Identifier of the queried MiniMax video generation task."),
    status: s.string("Current task status, for example Preparing, Queueing, Processing, Success, or Fail."),
    file_id: s.string("Identifier of the generated video file, present once the task succeeds."),
    base_resp: minimaxBaseRespSchema,
  },
  { optional: ["task_id", "status", "file_id", "base_resp"] },
);

const videoGenerationV2TaskSchema = s.looseRequiredObject(
  "MiniMax H3 video generation task response.",
  {
    id: s.string("MiniMax H3 video task identifier."),
    model: s.string("MiniMax model that processed the task."),
    status: s.stringEnum("Current task status.", videoGenerationV2Statuses),
    error: s.unknownObject("Task error details when generation fails."),
    created_at: s.integer("Unix timestamp when MiniMax created the task."),
    updated_at: s.integer("Unix timestamp when MiniMax last updated the task."),
    content: s.looseRequiredObject("Generated video content.", {
      url: s.string("Generated video URL."),
    }),
    resolution: s.string("Generated video resolution."),
    duration: s.integer("Generated video duration in seconds."),
    usage: s.unknownObject("MiniMax H3 video usage details."),
    ratio: s.string("Generated video aspect ratio."),
    task_type: s.string("MiniMax H3 video task type."),
  },
  {
    optional: [
      "id",
      "model",
      "status",
      "error",
      "created_at",
      "updated_at",
      "content",
      "resolution",
      "duration",
      "usage",
      "ratio",
      "task_type",
    ],
  },
);

const videoGenerationV2CreatedOutputSchema = s.looseRequiredObject("MiniMax H3 video task creation response.", {
  task_id: s.string("Identifier of the asynchronous MiniMax H3 video generation task."),
});

const videoGenerationV2QueryOutputSchema = s.looseRequiredObject("MiniMax H3 video task query response.", {
  task: videoGenerationV2TaskSchema,
});

const videoGenerationV2ListOutputSchema = s.looseRequiredObject("MiniMax H3 video task list response.", {
  items: s.array("MiniMax H3 video tasks.", videoGenerationV2TaskSchema),
  total: s.integer("Total matching MiniMax H3 video task count."),
});

const videoGenerationV2DeleteOutputSchema = s.looseRequiredObject("MiniMax H3 video task deletion response.", {
  task_id: s.string("Identifier of the deleted MiniMax H3 video generation task."),
  action: s.stringEnum("Deletion action name.", ["cancel", "delete"]),
  status: s.string("Deletion status."),
});

const videoFileOutputSchema = s.looseRequiredObject(
  "MiniMax file retrieval response for a generated video.",
  {
    file: s.looseRequiredObject(
      "MiniMax file object with download metadata.",
      {
        file_id: s.string("MiniMax file identifier."),
        bytes: s.integer("Size of the file in bytes."),
        created_at: s.integer("File creation time as Unix seconds."),
        filename: s.string("File name assigned by MiniMax."),
        purpose: s.string("Purpose associated with the file."),
        download_url: s.string("Temporary URL to download the generated video."),
      },
      { optional: ["file_id", "bytes", "created_at", "filename", "purpose", "download_url"] },
    ),
    base_resp: minimaxBaseRespSchema,
  },
  { optional: ["file", "base_resp"] },
);

const textToAudioOutputSchema = s.looseRequiredObject(
  "MiniMax text-to-audio response.",
  {
    data: s.nullable(
      s.looseRequiredObject(
        "Synthesized audio payload. MiniMax may return null.",
        {
          audio: s.string("Hex-encoded audio, or a download URL when output_format is url."),
          status: s.integer("Synthesis status where 1 means synthesizing and 2 means finished."),
          subtitle_file: s.string("Download link for the generated subtitle file."),
        },
        { optional: ["audio", "status", "subtitle_file"] },
      ),
    ),
    extra_info: s.looseRequiredObject(
      "Additional information about the synthesized audio.",
      {
        audio_length: s.integer("Audio duration in milliseconds."),
        audio_sample_rate: s.integer("Sample rate of the generated audio."),
        audio_size: s.integer("Size of the generated audio in bytes."),
        bitrate: s.integer("Bitrate of the generated audio."),
        audio_format: s.string("Format of the generated audio, for example mp3, pcm, or flac."),
        audio_channel: s.integer("Number of audio channels where 1 is mono and 2 is stereo."),
        invisible_character_ratio: s.number("Share of invalid characters in the submitted text."),
        usage_characters: s.integer("Number of billable characters used by this synthesis."),
        word_count: s.integer(
          "Spoken word count covering Chinese characters, digits, and letters, but not punctuation.",
        ),
      },
      {
        optional: [
          "audio_length",
          "audio_sample_rate",
          "audio_size",
          "bitrate",
          "audio_format",
          "audio_channel",
          "invisible_character_ratio",
          "usage_characters",
          "word_count",
        ],
      },
    ),
    trace_id: s.string("MiniMax session identifier used when reporting an issue."),
    base_resp: minimaxBaseRespSchema,
  },
  { optional: ["data", "extra_info", "trace_id", "base_resp"] },
);

export const minimaxActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_models",
    operationType: "read",
    description:
      "List MiniMax models available to the API key, preferring MiniMax-M3.1-Flash, MiniMax-M4, then MiniMax-M3 and hiding legacy text models by default.",
    inputSchema: s.object(
      "Options for listing MiniMax models. Non-text models are preserved.",
      {
        include_legacy: s.boolean({
          description: "Return the complete upstream model list, including legacy text models.",
          default: false,
        }),
      },
      { optional: ["include_legacy"] },
    ),
    outputSchema: s.looseRequiredObject("MiniMax model list response.", {
      object: s.string("Object type returned by MiniMax, usually list."),
      data: s.array("MiniMax models returned by the API.", modelSchema),
    }),
  }),
  defineProviderAction(service, {
    name: "retrieve_model",
    operationType: "read",
    description: "Retrieve OpenAI-compatible metadata for one MiniMax model.",
    inputSchema: modelIdInputSchema,
    outputSchema: modelSchema,
  }),
  defineProviderAction(service, {
    name: "create_response",
    operationType: "write",
    description: "Create a non-streaming MiniMax response using the OpenAI Responses API shape.",
    inputSchema: createResponseInputSchema,
    outputSchema: createResponseOutputSchema,
  }),
  defineProviderAction(service, {
    name: "estimate_input_tokens",
    operationType: "read",
    description: "Estimate MiniMax response input tokens without invoking the model.",
    inputSchema: estimateInputTokensInputSchema,
    outputSchema: s.looseRequiredObject("MiniMax input token estimate response.", {
      object: s.string("Object type returned by MiniMax, usually response.input_tokens."),
      input_tokens: s.integer("Estimated input token count."),
    }),
  }),
  defineProviderAction(service, {
    name: "create_video_generation_v2",
    operationType: "write",
    description: "Create a MiniMax H3 video generation task with text, image, video, or audio content.",
    inputSchema: videoGenerationV2InputSchema,
    outputSchema: videoGenerationV2CreatedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "text_to_video",
    operationType: "write",
    description: "Create a MiniMax asynchronous text-to-video generation task.",
    inputSchema: textToVideoInputSchema,
    outputSchema: videoTaskCreatedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "image_to_video",
    operationType: "write",
    description: "Create a MiniMax asynchronous image-to-video generation task from a first frame image.",
    inputSchema: imageToVideoInputSchema,
    outputSchema: videoTaskCreatedOutputSchema,
  }),
  defineProviderAction(service, {
    name: "query_video_generation",
    operationType: "read",
    description: "Query the status of a MiniMax video generation task and read its file id when it completes.",
    inputSchema: queryVideoGenerationInputSchema,
    outputSchema: videoTaskStatusOutputSchema,
  }),
  defineProviderAction(service, {
    name: "query_video_generation_v2",
    operationType: "read",
    description: "Query a MiniMax H3 video generation task.",
    inputSchema: queryVideoGenerationInputSchema,
    outputSchema: videoGenerationV2QueryOutputSchema,
  }),
  defineProviderAction(service, {
    name: "list_video_generation_v2",
    operationType: "read",
    description: "List MiniMax H3 video generation tasks.",
    inputSchema: listVideoGenerationV2InputSchema,
    outputSchema: videoGenerationV2ListOutputSchema,
  }),
  defineProviderAction(service, {
    name: "delete_video_generation_v2",
    operationType: "destructive",
    description: "Delete a MiniMax H3 video generation task.",
    inputSchema: queryVideoGenerationInputSchema,
    outputSchema: videoGenerationV2DeleteOutputSchema,
  }),
  defineProviderAction(service, {
    name: "download_video",
    operationType: "read",
    description: "Retrieve the download URL and metadata for a generated MiniMax video file.",
    inputSchema: downloadVideoInputSchema,
    outputSchema: videoFileOutputSchema,
  }),
  defineProviderAction(service, {
    name: "text_to_audio",
    operationType: "write",
    description: "Synthesize text into audio with the MiniMax T2A v2 API.",
    inputSchema: textToAudioInputSchema,
    outputSchema: textToAudioOutputSchema,
  }),
];
