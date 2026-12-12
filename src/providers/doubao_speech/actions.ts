import type { ProviderActionDefinition } from "../../core/provider-definition.ts";
import type { JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "doubao_speech";
const ttsAudioFormats = ["mp3", "wav", "pcm", "ogg_opus"] as const;
const taskIdSchema = s.nonEmptyString("The opaque Doubao Speech task identifier returned by the selected connection.");
const sttLifecycle = {
  startActionId: "doubao_speech.submit_stt",
  statusActionId: "doubao_speech.get_stt",
};

const utteranceSchema = s.object(
  "A recognized speech segment.",
  {
    text: s.string("The recognized segment text."),
    startTime: s.nonNegativeInteger("The segment start time in milliseconds."),
    endTime: s.nonNegativeInteger("The segment end time in milliseconds."),
  },
  { required: ["text", "startTime", "endTime"] },
);
const sttTaskSchema: JsonSchema = s.oneOf(
  [
    s.object(
      "A queued or running speech recognition task.",
      {
        taskId: taskIdSchema,
        state: s.literal("processing", { description: "The task is queued or processing." }),
        progress: s.number("The task progress percentage when available.", { minimum: 0, maximum: 100 }),
      },
      { required: ["taskId", "state"], optional: ["progress"] },
    ),
    s.object(
      "A completed speech recognition task.",
      {
        taskId: taskIdSchema,
        state: s.literal("succeeded", { description: "The task succeeded." }),
        text: s.string("The complete recognized text."),
        utterances: s.array("Recognized speech segments.", utteranceSchema),
        duration: s.nonNegativeInteger("The source audio duration in milliseconds."),
      },
      { required: ["taskId", "state", "text"], optional: ["utterances", "duration"] },
    ),
    s.object(
      "A failed speech recognition task.",
      {
        taskId: taskIdSchema,
        state: s.literal("failed", { description: "The task failed." }),
        error: s.object(
          "The terminal speech recognition error.",
          {
            code: s.integer("The upstream speech recognition status code."),
            message: s.string("The upstream error message."),
          },
          { required: ["code", "message"] },
        ),
      },
      { required: ["taskId", "state", "error"] },
    ),
  ],
  { description: "The normalized Doubao speech recognition task state." },
);

export const doubaoSpeechActions: ProviderActionDefinition[] = [
  defineProviderAction(service, {
    name: "generate_speech",
    operationType: "read",
    description: "Synthesize speech audio synchronously with Doubao Speech.",
    inputSchema: s.actionInput(
      {
        text: s.string("The text to synthesize.", { minLength: 1, maxLength: 10000 }),
        voice: s.nonEmptyString("The Doubao Speech speaker ID."),
        format: s.withDefault(s.stringEnum("The synthesized audio format.", ttsAudioFormats), "mp3"),
        sampleRate: s.withEnum(
          s.integer("The audio sample rate in hertz. Defaults to 48000 for ogg_opus and 24000 for other formats."),
          [8000, 16000, 22050, 24000, 32000, 44100, 48000],
        ),
        speechRate: s.integer("Speech rate adjustment from -50 to 100, where 0 is normal speed.", {
          minimum: -50,
          maximum: 100,
        }),
        loudnessRate: s.integer("Loudness adjustment from -50 to 100, where 0 is normal volume.", {
          minimum: -50,
          maximum: 100,
        }),
      },
      ["text", "voice"],
      "A Doubao Speech synchronous synthesis request.",
    ),
    outputSchema: s.actionOutput(
      {
        audioUrl: s.nonEmptyString("The downloadable synthesized audio URL."),
        format: s.stringEnum("The synthesized audio format.", ttsAudioFormats),
        sampleRate: s.integer("The audio sample rate in hertz."),
        requestedTextLength: s.nonNegativeInteger("The input text length in UTF-16 code units."),
        synthesizedTextLength: s.nonNegativeInteger(
          "The synthesized text word count reported by Doubao Speech when available.",
        ),
      },
      "The synthesized speech audio output.",
      ["audioUrl", "format", "sampleRate"],
    ),
  }),
  defineProviderAction(service, {
    name: "submit_stt",
    operationType: "write",
    description: "Submit an asynchronous Doubao recording-file speech recognition task.",
    followUpActions: [sttLifecycle.statusActionId],
    asyncLifecycle: sttLifecycle,
    inputSchema: s.actionInput(
      {
        audioUrl: s.nonEmptyString("A public URL for the audio file to recognize."),
        format: s.stringEnum("The audio container format.", ["raw", "wav", "mp3", "ogg"]),
        language: s.string("The recognition language code, such as zh-CN or en-US."),
        enableSpeakerInfo: s.withDefault(s.boolean("Whether to return speaker clustering information."), false),
      },
      ["audioUrl", "format"],
      "A Doubao recording-file speech recognition request.",
    ),
    outputSchema: s.actionOutput({ taskId: taskIdSchema }, "The submitted speech recognition task handle."),
  }),
  defineProviderAction(service, {
    name: "get_stt",
    operationType: "read",
    description: "Retrieve a Doubao recording-file speech recognition task state and output.",
    asyncLifecycle: sttLifecycle,
    inputSchema: s.actionInput({ taskId: taskIdSchema }, ["taskId"], "A speech recognition task lookup."),
    outputSchema: sttTaskSchema,
  }),
];
