import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "transcriptfetch";

const metaSchema = s.object("Request details TranscriptFetch returns with every answer.", {
  requestId: s.nonEmptyString("The request identifier to quote when asking TranscriptFetch for support."),
  creditsSpent: s.nonNegativeInteger("The credits this request cost. A failed request costs none."),
  creditsRemaining: s.nullableInteger("The credits left on the account after this request, or null when unlimited."),
});

const videoRowSchema = s.looseObject(
  "One video in a listing. Its url can be passed as the video of get_transcript as it is.",
  {
    videoId: s.nonEmptyString("The platform's own identifier for the video."),
    url: s.url("The address of the video."),
    title: s.string("The video title."),
    duration: s.nullableNumber("The length in seconds, when the source reports it."),
    channel: s.nullableString("The name of the channel or creator."),
    publishedAt: s.nullableString(
      "When the video was uploaded. Exact on TikTok and Instagram, approximate on YouTube listings.",
    ),
    stats: s.nullable(s.looseObject("Engagement counts where the source exposes them, such as plays.")),
  },
  { required: ["videoId", "url"] },
);

const videoListOutputProperties = {
  platform: s.nullableString("The platform the videos come from: youtube, tiktok or instagram."),
  videos: s.array("The videos on this page.", videoRowSchema),
  cursor: s.nullableString("The cursor for the next page, or null when there is none."),
  hasMore: s.boolean("Whether another page can be read with the cursor."),
  notice: s.nullableString("A caveat about the listing, such as a note that a channel has no such tab."),
  meta: metaSchema,
};

const limitSchema = s.integer("How many videos to return on one page, 1 to 50. Defaults to 5.", {
  minimum: 1,
  maximum: 50,
});

const cursorSchema = s.nonEmptyString(
  "The cursor returned by the previous page. Omit it for the first page. Send the same other options with it.",
);

const getCreditsAction = defineProviderAction(service, {
  name: "get_credits",
  operationType: "read",
  description: "Get the credits left on the TranscriptFetch account the connected API key belongs to. Free to call.",
  requiredScopes: [],
  inputSchema: s.object("The input payload for reading the TranscriptFetch credit balance.", {}),
  outputSchema: s.object("The TranscriptFetch credit balance.", {
    creditsRemaining: s.nullableInteger("The credits the account can still spend, or null for an unlimited account."),
    userId: s.nullableString("The identifier of the account the API key belongs to."),
    meta: metaSchema,
  }),
});

const getTranscriptAction = defineProviderAction(service, {
  name: "get_transcript",
  operationType: "read",
  description:
    "Get the transcript of a video from a YouTube, TikTok or Instagram link, a YouTube video id or a direct media file link. Reads the caption track when there is one; otherwise it can transcribe the audio, which costs more credits and may take a while for long media.",
  requiredScopes: [],
  inputSchema: s.object(
    "The input payload for a TranscriptFetch transcript.",
    {
      video: s.nonWhitespaceString(
        "The video link, the 11-character YouTube video id, or a direct media file link (mp4, mp3, wav and similar).",
        { maxLength: 2000 },
      ),
      language: s.nonWhitespaceString(
        'YouTube only. "original" for the language spoken in the video (never a dub or a translation), or a language code such as es, ja or pt-BR for that caption track. Omit it for the default track.',
        { maxLength: 40 },
      ),
      mode: s.stringEnum(
        "Where the text may come from. auto (default) reads captions and transcribes the audio when there are none, at 1 credit per started 5 minutes of audio. captions never pays for audio and fails when there is no caption track. audio always transcribes the audio.",
        ["auto", "captions", "audio"],
      ),
      timestamps: s.boolean(
        "Whether to return the timed segments as well as the text. Defaults to false here, so the answer holds the text alone and stays small.",
      ),
    },
    { optional: ["language", "mode", "timestamps"] },
  ),
  outputSchema: s.object("The transcript TranscriptFetch returned.", {
    transcript: s.looseObject(
      "The transcript in TranscriptFetch's shared shape. A field the source does not report is null.",
      {
        kind: s.string("Always transcript."),
        video_id: s.nonEmptyString("The item's id on its platform, or the address for a direct file."),
        url: s.nullableString("The canonical address of the item."),
        platform: s.string("Where the item lives: youtube, tiktok, instagram or file."),
        title: s.nullableString("The title, or the caption of a TikTok or Instagram post."),
        channel: s.nullableString("The creator, as the platform names them."),
        duration: s.nullableNumber("The length in seconds, when the source reports it."),
        language: s.nullableString("The language of the words, as a language code."),
        source: s.string("Where the words came from: captions or audio (transcribed from the sound)."),
        text: s.nullableString("The whole transcript as one string."),
        segments: s.nullable(
          s.array(
            "The timed lines of the transcript. Present only when timestamps is true.",
            s.looseObject(
              "One timed line of the transcript.",
              {
                start: s.number("Where the line starts, in seconds."),
                duration: s.number("How long the line lasts, in seconds."),
                text: s.string("The words in this line."),
              },
              { required: ["start", "text"] },
            ),
          ),
        ),
      },
      { required: ["video_id", "platform", "source"] },
    ),
    meta: metaSchema,
  }),
});

const searchVideosAction = defineProviderAction(service, {
  name: "search_videos",
  operationType: "read",
  description:
    "Search for videos by keyword on YouTube, TikTok or Instagram. Each result's url can be passed to get_transcript. Read one page at a time and pass the returned cursor for the next.",
  requiredScopes: [],
  followUpActions: [`${service}.get_transcript`],
  inputSchema: s.object(
    "The input payload for a TranscriptFetch video search.",
    {
      query: s.nonWhitespaceString("The keywords to search for.", { maxLength: 2000 }),
      platform: s.stringEnum("Where to search. Defaults to youtube.", ["youtube", "tiktok", "instagram"]),
      upload_date: s.stringEnum("YouTube only. Keep videos uploaded within this period.", [
        "hour",
        "today",
        "week",
        "month",
        "year",
      ]),
      duration: s.stringEnum(
        "YouTube only. Keep short (under 4 minutes), medium (4 to 20 minutes) or long (over 20 minutes) videos.",
        ["short", "medium", "long"],
      ),
      limit: limitSchema,
      cursor: cursorSchema,
    },
    { optional: ["platform", "upload_date", "duration", "limit", "cursor"] },
  ),
  outputSchema: s.object("One page of search results.", videoListOutputProperties),
});

const listChannelVideosAction = defineProviderAction(service, {
  name: "list_channel_videos",
  operationType: "read",
  description:
    "List the videos a channel or creator has published, newest first, one page at a time. Works for a YouTube channel, a TikTok profile and an Instagram profile.",
  requiredScopes: [],
  followUpActions: [`${service}.get_transcript`],
  inputSchema: s.object(
    "The input payload for listing a channel's videos with TranscriptFetch.",
    {
      channel: s.nonWhitespaceString(
        "YouTube: an @handle, a /channel/UC... link or a UC... id. TikTok: a profile link such as tiktok.com/@user. Instagram: a profile link such as instagram.com/user/.",
        { maxLength: 2000 },
      ),
      limit: limitSchema,
      cursor: cursorSchema,
    },
    { optional: ["limit", "cursor"] },
  ),
  outputSchema: s.object("One page of a channel's videos.", videoListOutputProperties),
});

const listPlaylistVideosAction = defineProviderAction(service, {
  name: "list_playlist_videos",
  operationType: "read",
  description: "List the videos in a YouTube or TikTok playlist, one page at a time.",
  requiredScopes: [],
  followUpActions: [`${service}.get_transcript`],
  inputSchema: s.object(
    "The input payload for listing a playlist's videos with TranscriptFetch.",
    {
      playlist: s.nonWhitespaceString(
        "YouTube: a playlist link or a PL... id. TikTok: a playlist link such as tiktok.com/@user/playlist/name-id.",
        { maxLength: 2000 },
      ),
      limit: limitSchema,
      cursor: cursorSchema,
    },
    { optional: ["limit", "cursor"] },
  ),
  outputSchema: s.object("One page of a playlist's videos.", videoListOutputProperties),
});

export const transcriptfetchActions: ActionDefinition[] = [
  getCreditsAction,
  getTranscriptAction,
  searchVideosAction,
  listChannelVideosAction,
  listPlaylistVideosAction,
];
