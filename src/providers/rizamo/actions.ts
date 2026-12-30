import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "rizamo";

const accountsRead = ["accounts:read"];
const analyticsRead = ["analytics:read"];
const mediaWrite = ["media:write"];
const postsRead = ["posts:read"];
const postsWrite = ["posts:write"];

const postFormats = [
  "feed",
  "carousel",
  "reel",
  "story",
  "video",
  "short",
  "photo",
  "document",
  "pin",
  "event",
  "offer",
];

const postStatuses = ["draft", "scheduled", "published", "partially_published", "failed"];

const profileIdSchema = s.nonEmptyString("The profile ID, starting with prof_, from list_profiles.");
const accountIdSchema = s.nonEmptyString("The account ID, starting with acc_, from list_accounts.");
const postIdSchema = s.nonEmptyString("The post ID, starting with post_, from create_post or list_posts.");
const cursorSchema = s.nonEmptyString("nextCursor from the previous page, sent with the same filters.");
const nextCursorSchema = s.nullableString("Send it as cursor to get the next page; null on the last page.");

const idempotencyKeySchema = s.stringPattern("^(?=.*[!-~])[ -~]{1,255}$", {
  description:
    "A new key for each new request, such as a UUID, up to 255 printable ASCII characters. Repeating the same request with the same key within 24 hours returns the first answer instead of acting twice.",
});

const mediaIdsSchema = s.array(
  "Media IDs, starting with med_, from create_media, in the order they should appear.",
  s.nonEmptyString("One media ID."),
  { maxItems: 50 },
);

const chainSchema = s.array(
  "Up to 24 more posts, each published as a reply to the one before. Networks without threads publish only the first post.",
  s.object(
    "One following post.",
    { text: s.string("Its text.", { maxLength: 25000 }), mediaIds: mediaIdsSchema },
    { optional: ["mediaIds"] },
  ),
  { maxItems: 24 },
);

const optionsSchema = s.looseObject(
  "Options for the target's own network, under that network's name. Every option of every network is listed at https://docs.rizamo.com/api/posts/create.",
  {
    tiktok: s.looseObject(
      "TikTok has no defaults: read get_tiktok_creator_info and ask the person before scheduling or publishing. To leave the choices to the TikTok app instead, send only draft: true.",
      {
        draft: s.boolean("Send the post to the creator's TikTok inbox, to be finished in the TikTok app."),
        disableComments: s.boolean("Turn comments off. Required to publish."),
        disableDuet: s.boolean("Turn Duet off. Required to publish a video."),
        disableStitch: s.boolean("Turn Stitch off. Required to publish a video."),
        isYourBrand: s.boolean("The post promotes the person's own business. Required to publish."),
        isBrandedContent: s.boolean("The post is a paid partnership. Required to publish."),
        isAiGenerated: s.boolean("Label the video as made with AI. Required to publish a video."),
        privacyLevel: s.stringEnum("Who can see a photo post. Required to publish photos.", [
          "everyone",
          "friends",
          "followers",
          "only_me",
        ]),
        consent: s.literal(true, {
          description:
            "True only after the person saw the post, the account and these choices, and accepted TikTok's Music Usage Confirmation. Required to publish.",
        }),
      },
      { required: [] },
    ),
    youtube: s.looseObject(
      "YouTube options, such as title, privacy, tags and thumbnailMediaId.",
      {
        madeForKids: s.boolean("Whether the video is made for kids, as the person declares it. Required to publish."),
        title: s.string("The video title. Left out, the first line of the text is used.", { maxLength: 100 }),
        privacy: s.stringEnum("Who can watch the video. Public when left out.", ["public", "unlisted", "private"]),
      },
      { required: [] },
    ),
    pinterest: s.looseObject(
      "Pinterest options, such as title and link.",
      { boardId: s.string("The board that gets the Pin, from list_pinterest_boards. Required to publish.") },
      { required: [] },
    ),
    discord: s.looseObject(
      "Discord options, such as title and tagIds for a forum channel.",
      { channelId: s.string("The channel that gets the message, from list_discord_channels. Required to publish.") },
      { required: [] },
    ),
    slack: s.looseObject(
      "Slack options.",
      {
        channelId: s.string(
          "The channel that gets the message, from list_slack_channels, or the ID of a private channel Rizamo was invited to. Required to publish.",
        ),
      },
      { required: [] },
    ),
    linkedin: s.looseObject(
      "LinkedIn options, such as poll and visibility.",
      { title: s.string("The title shown on a document or video. Required for a document.", { maxLength: 200 }) },
      { required: [] },
    ),
  },
  { required: [] },
);

const targetsSchema = s.array(
  "Where the post goes: one entry for each account and format, all in the same profile. The same account can take a reel and a story.",
  s.object(
    "One account and format, with its own version of the post when it needs one.",
    {
      accountId: accountIdSchema,
      format: s.stringEnum(
        "What to publish. Left out, the media decides: one video becomes a reel or video, several images a carousel, anything else a feed post.",
        postFormats,
      ),
      text: s.nullableString("Text for this target only. Null or left out uses the post's text.", { maxLength: 25000 }),
      mediaIds: s.nullable(mediaIdsSchema),
      firstComment: s.nullableString("A comment to add right after the post goes out, where the network allows it.", {
        maxLength: 2200,
      }),
      options: optionsSchema,
    },
    { optional: ["format", "text", "mediaIds", "firstComment", "options"] },
  ),
  { minItems: 1, maxItems: 100 },
);

const queueSchema = s.boolean(
  "Schedule at the next free posting time of the profile's queue. Never together with scheduledAt.",
);

const newPostFields: Record<string, JsonSchema> = {
  profileId: profileIdSchema,
  targets: targetsSchema,
  text: s.string(
    "The text of every target that has none of its own. Send an empty string for media without a caption.",
    {
      maxLength: 25000,
    },
  ),
  mediaIds: mediaIdsSchema,
  chain: chainSchema,
  status: s.stringEnum("draft, the default, never publishes. scheduled needs a future scheduledAt or queue: true.", [
    "draft",
    "scheduled",
  ]),
  scheduledAt: s.dateTime("When it goes out, with Z or an offset, such as 2027-01-15T09:00:00Z."),
  queue: queueSchema,
};

const mediaSchema = s.looseObject(
  "One image, video or PDF.",
  {
    id: s.string("The media ID, starting with med_."),
    type: s.string("image, video or document."),
    status: s.string("uploading, ready or failed. Only ready media can go on a post."),
    url: s.nullableString("A link to the file that expires after a few hours."),
    alt: s.string("The description for people who cannot see it."),
    contentType: s.string("The file type, such as image/jpeg."),
    size: s.integer("The size in bytes."),
    width: s.nullableInteger("The width in pixels."),
    height: s.nullableInteger("The height in pixels."),
    duration: s.nullableNumber("The length of a video in seconds."),
  },
  { required: ["id", "type", "status"] },
);

const postTargetSchema = s.looseObject(
  "The post on one account.",
  {
    accountId: s.string("The account ID."),
    network: s.string("The social network."),
    format: s.string("What it publishes there."),
    status: s.string("pending, publishing, published, failed, or unknown when the network never confirmed."),
    url: s.nullableString("The address of the published post, when the network gives one."),
    error: s.nullableString("Why it failed or is unknown, or a note on a published post."),
    waiting: s.nullableString("Why it is being held back, such as a daily posting limit."),
    removal: s.nullableString(
      "After a delete: removed, not_supported when it is still live there, failed when the network refused, or kept.",
    ),
  },
  { required: ["accountId", "network", "format", "status"] },
);

const postSchema = s.looseObject(
  "A Rizamo post with the state of each target.",
  {
    id: s.string("The post ID."),
    profileId: s.string("The profile the post belongs to."),
    status: s.stringEnum("The overall status. Each target has its own.", postStatuses),
    text: s.string("The shared text."),
    media: s.array("The shared media.", mediaSchema),
    targets: s.array("The post on each account.", postTargetSchema),
    scheduledAt: s.nullableString("When it goes or went out, in UTC."),
    publishedAt: s.nullableString("When it was published."),
    deletedAt: s.nullableString("When it was deleted. It can be restored for 30 days."),
  },
  { required: ["id", "profileId", "status", "text", "targets", "scheduledAt"] },
);

const channelListSchema = (description: string, item: JsonSchema): JsonSchema =>
  s.looseObject(
    description,
    { accountId: s.string("The account ID."), items: s.array("In the order the network gives them.", item) },
    { required: ["accountId", "items"] },
  );

const analyticsPeriodFields: Record<string, JsonSchema> = {
  days: s.integer("The last this many complete days, up to yesterday. 30 when neither days nor from is given.", {
    minimum: 1,
    maximum: 365,
  }),
  from: s.date("The first day, instead of days."),
  to: s.date("The last day, with from. Yesterday when left out."),
  profileId: profileIdSchema,
  timeZone: s.nonEmptyString("The IANA time zone the days are in. Left out, the profile's own."),
};

const postResultSchema = s.looseObject(
  "One post on its network. A number the network does not give is missing.",
  {
    networkPostId: s.string("The ID of the post on its network, in Rizamo."),
    postId: s.nullableString("The Rizamo post; null when it was made elsewhere."),
    accountId: s.string("The account ID."),
    network: s.string("The social network."),
    format: s.string("What was published."),
    caption: s.nullableString("The text."),
    url: s.nullableString("The address of the post."),
    publishedAt: s.string("When it was published."),
    views: s.integer("Views so far."),
    reach: s.integer("People reached so far."),
    engagements: s.integer("Engagements so far."),
    engagementRate: s.number("Engagements per 100 people reached."),
  },
  { required: ["networkPostId", "postId", "accountId", "network", "format", "publishedAt"] },
);

const comparedNumberSchema = (description: string): JsonSchema =>
  s.looseObject(
    description,
    {
      value: s.number("The number for the period. Missing when Rizamo does not have it."),
      previous: s.number("The number for the period before. Missing when Rizamo does not have all of it."),
    },
    { required: [] },
  );

export const rizamoActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "list_profiles",
    operationType: "read",
    description:
      "List the brands or clients the key can reach, each with its time zone. A post belongs to one profile and goes only to that profile's accounts.",
    requiredScopes: accountsRead,
    providerPermissions: accountsRead,
    inputSchema: s.requiredObject("No input is needed to list profiles.", {}),
    outputSchema: s.looseRequiredObject("The profiles.", {
      items: s.array(
        "Every profile the key reaches.",
        s.looseObject(
          "One brand or client.",
          {
            id: s.string("The profile ID, starting with prof_."),
            name: s.string("The profile's name."),
            timeZone: s.string("Its IANA time zone."),
          },
          { required: ["id", "name", "timeZone"] },
        ),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_accounts",
    operationType: "read",
    description:
      "List the connected social accounts, with the network, handle, status, and the formats and capabilities each one has. Use the IDs as create_post targets.",
    requiredScopes: accountsRead,
    providerPermissions: accountsRead,
    inputSchema: s.object(
      "Filters and paging.",
      {
        profileId: profileIdSchema,
        status: s.stringEnum("Only accounts in this state. disconnected accounts need a new login in Rizamo.", [
          "connected",
          "expiring",
          "disconnected",
        ]),
        limit: s.integer("Accounts per page. Left out, every account comes at once.", { minimum: 1, maximum: 200 }),
        cursor: cursorSchema,
      },
      { optional: ["profileId", "status", "limit", "cursor"] },
    ),
    outputSchema: s.looseRequiredObject("A page of accounts.", {
      items: s.array(
        "The accounts.",
        s.looseObject(
          "One social account.",
          {
            id: s.string("The account ID, starting with acc_."),
            profileId: s.string("The profile it belongs to."),
            network: s.string("The social network."),
            handle: s.string("The handle on the network."),
            name: s.string("The display name."),
            status: s.string("connected, expiring or disconnected."),
            billing: s.string("active, awaiting_payment or paused. Only active accounts publish."),
            formats: s.stringArray("The formats it can publish."),
            capabilities: s.stringArray("What it can do, such as publish, comments or analytics."),
          },
          { required: ["id", "profileId", "network", "handle", "name", "status", "formats", "capabilities"] },
        ),
      ),
      nextCursor: nextCursorSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "get_tiktok_creator_info",
    operationType: "read",
    description:
      "Read the posting choices TikTok allows an account right now. TikTok asks apps to show the person the creator's name and these choices before every post.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.requiredObject("The TikTok account.", { accountId: accountIdSchema }),
    outputSchema: s.looseRequiredObject("The account's posting choices.", {
      accountId: s.string("The account ID."),
      nickname: s.nullableString("The creator's name, to show to the person."),
      username: s.nullableString("The creator's handle."),
      privacyLevels: s.stringArray("Who can see a photo post. The person picks one."),
      commentDisabled: s.boolean("When true, posts must set disableComments to true."),
      duetDisabled: s.boolean("When true, videos must set disableDuet to true."),
      stitchDisabled: s.boolean("When true, videos must set disableStitch to true."),
      maxVideoSeconds: s.nullableInteger("The longest video the account may post."),
    }),
    followUpActions: ["rizamo.create_post"],
  }),
  defineProviderAction(service, {
    name: "list_discord_channels",
    operationType: "read",
    description:
      "List the channels of a Discord account's server and whether Rizamo can post in each. Every Discord post names one, as options.discord.channelId.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.requiredObject("The Discord account.", { accountId: accountIdSchema }),
    outputSchema: channelListSchema(
      "The server's channels.",
      s.looseObject(
        "One channel.",
        {
          id: s.string("The channel ID."),
          name: s.string("The channel name."),
          kind: s.string("text, announcement, forum or media."),
          canPost: s.boolean("Whether Rizamo can post there now."),
          problem: s.nullableString("Why it cannot, and what a server admin can change."),
          requiresTag: s.boolean("Whether each post needs one of the channel's tags."),
        },
        { required: ["id", "name", "kind", "canPost"] },
      ),
    ),
    followUpActions: ["rizamo.create_post"],
  }),
  defineProviderAction(service, {
    name: "list_slack_channels",
    operationType: "read",
    description:
      "List the public channels of a Slack account's workspace. Every Slack post names one, as options.slack.channelId.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.requiredObject("The Slack account.", { accountId: accountIdSchema }),
    outputSchema: channelListSchema(
      "The workspace's public channels.",
      s.looseObject(
        "One channel.",
        {
          id: s.string("The channel ID."),
          name: s.string("The channel name, without the #."),
          members: s.nullableInteger("How many people are in it."),
          joined: s.boolean("Whether Rizamo is already in it. If not, it joins with the first post."),
        },
        { required: ["id", "name", "joined"] },
      ),
    ),
    followUpActions: ["rizamo.create_post"],
  }),
  defineProviderAction(service, {
    name: "list_pinterest_boards",
    operationType: "read",
    description: "List the boards a Pinterest account can pin to. Every Pin names one, as options.pinterest.boardId.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.requiredObject("The Pinterest account.", { accountId: accountIdSchema }),
    outputSchema: channelListSchema(
      "The account's boards.",
      s.looseObject(
        "One board.",
        {
          id: s.string("The board ID."),
          name: s.string("The board name."),
          privacy: s.string("public, protected or secret."),
        },
        { required: ["id", "name", "privacy"] },
      ),
    ),
    followUpActions: ["rizamo.create_post"],
  }),
  defineProviderAction(service, {
    name: "create_media",
    operationType: "write",
    description:
      "Add an image, video or PDF from a public address, ready to use in a post when this returns. Media that no post uses within 7 days is deleted.",
    requiredScopes: mediaWrite,
    providerPermissions: mediaWrite,
    inputSchema: s.object(
      "The file to add.",
      {
        url: s.url(
          "A public http or https address of a JPEG, PNG, WebP, MP4, MOV or PDF file. Its host must send the file's type and size, and the whole file within 30 seconds.",
        ),
        alt: s.string("A description of the image for people who cannot see it.", { maxLength: 1000 }),
        profileId: s.nonEmptyString("The profile that owns the file. Left out, the first post that uses it decides."),
        idempotencyKey: idempotencyKeySchema,
      },
      { optional: ["alt", "profileId", "idempotencyKey"] },
    ),
    outputSchema: s.looseRequiredObject("The added file.", { media: mediaSchema }),
    followUpActions: ["rizamo.create_post"],
  }),
  defineProviderAction(service, {
    name: "validate_post",
    operationType: "read",
    description:
      "Check a post against every target network's rules without creating it. problems stop it now; for a draft, what would stop it when it goes out comes as warnings instead. Also says what Rizamo will change in the files and what X would charge.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.object("The post to check.", newPostFields, {
      optional: ["mediaIds", "chain", "status", "scheduledAt", "queue"],
    }),
    outputSchema: s.looseRequiredObject("The result of the check.", {
      ok: s.boolean(
        "True when the post can be created as it is. A draft can still have warnings to fix before it goes out.",
      ),
      problems: s.array(
        "What has to change first.",
        s.looseRequiredObject("One problem.", {
          accountId: s.nullableString("The account it is about; null for the whole post."),
          message: s.string("What is wrong and how to fix it."),
        }),
      ),
      warnings: s.array(
        "What does not stop it now. For a draft this includes what would stop it from going out, so fix these before publishing.",
        s.looseRequiredObject("One warning.", {
          accountId: s.nullableString("The account it is about; null for the whole post."),
          message: s.string("The warning."),
        }),
      ),
      targets: s.array(
        "The format, file changes and cost of each target.",
        s.unknownObject("accountId, network, format, changes and cost."),
      ),
      scheduledAt: s.nullableString("When it would go out, in UTC."),
    }),
    followUpActions: ["rizamo.create_post"],
  }),
  defineProviderAction(service, {
    name: "create_post",
    operationType: "write",
    description:
      "Create a post for one or more accounts of a profile, as a draft or scheduled. A draft never goes out on its own: use publish_post to send it now.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.object(
      "The post to create.",
      { ...newPostFields, idempotencyKey: idempotencyKeySchema },
      { optional: ["mediaIds", "chain", "status", "scheduledAt", "queue", "idempotencyKey"] },
    ),
    outputSchema: postSchema,
    followUpActions: ["rizamo.publish_post", "rizamo.get_post", "rizamo.update_post"],
  }),
  defineProviderAction(service, {
    name: "get_post",
    operationType: "read",
    description: "Get one post with each target's status, its address once live, and why it failed when it did.",
    requiredScopes: postsRead,
    providerPermissions: postsRead,
    inputSchema: s.requiredObject("The post to read.", { postId: postIdSchema }),
    outputSchema: postSchema,
  }),
  defineProviderAction(service, {
    name: "list_posts",
    operationType: "read",
    description:
      "List the posts made in Rizamo, page by page, filtered by status, profile, account, dates or text. Posts made in the networks' own apps are not included.",
    requiredScopes: postsRead,
    providerPermissions: postsRead,
    inputSchema: s.object(
      "Filters and paging.",
      {
        status: s.stringEnum("Only posts with this status.", postStatuses),
        profileId: profileIdSchema,
        accountId: accountIdSchema,
        from: s.dateTime("Only posts whose scheduled time, or creation time without one, is this or later."),
        to: s.dateTime("Only posts whose scheduled time, or creation time without one, is this or earlier."),
        q: s.nonEmptyString("Only posts whose text contains this, in any case.", { maxLength: 200 }),
        order: s.stringEnum("desc, the default, puts the latest first; asc the earliest.", ["desc", "asc"]),
        limit: s.integer("Posts per page. 100 when left out.", { minimum: 1, maximum: 200 }),
        cursor: cursorSchema,
      },
      { optional: ["status", "profileId", "accountId", "from", "to", "q", "order", "limit", "cursor"] },
    ),
    outputSchema: s.looseRequiredObject("A page of posts.", {
      items: s.array("The posts.", postSchema),
      nextCursor: nextCursorSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "update_post",
    operationType: "write",
    description:
      "Change a draft or scheduled post, schedule a draft, or move a scheduled post back to draft. What is left out stays as it is, but targets, mediaIds and chain replace the whole list. Targets already live do not change.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.requireAnyProperty(
      s.object(
        "The post and at least one change.",
        {
          postId: postIdSchema,
          text: s.string("The new shared text.", { maxLength: 25000 }),
          mediaIds: mediaIdsSchema,
          chain: chainSchema,
          targets: targetsSchema,
          status: s.stringEnum("scheduled to schedule a draft, draft to stop a scheduled post.", [
            "draft",
            "scheduled",
          ]),
          scheduledAt: s.nullable(s.dateTime("The new time, with Z or an offset. Null takes a draft's time away.")),
          queue: queueSchema,
        },
        { optional: ["text", "mediaIds", "chain", "targets", "status", "scheduledAt", "queue"] },
      ),
      ["text", "mediaIds", "chain", "targets", "status", "scheduledAt", "queue"],
    ),
    outputSchema: postSchema,
    followUpActions: ["rizamo.publish_post", "rizamo.get_post"],
  }),
  defineProviderAction(service, {
    name: "publish_post",
    operationType: "write",
    description:
      "Publish a post now, on every target that is not live yet, failed ones included; unknown ones are left alone. It answers before the networks do: read get_post until each target is published, failed or unknown.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.object(
      "The post to publish.",
      { postId: postIdSchema, idempotencyKey: idempotencyKeySchema },
      { optional: ["idempotencyKey"] },
    ),
    outputSchema: postSchema,
    followUpActions: ["rizamo.get_post"],
    asyncLifecycle: { startActionId: "rizamo.publish_post", statusActionId: "rizamo.get_post" },
  }),
  defineProviderAction(service, {
    name: "delete_post",
    operationType: "destructive",
    description:
      "Delete a post and remove it from the networks that allow it. Each target's removal says what happened. The Rizamo post can be restored for 30 days, but what left a network does not come back.",
    requiredScopes: postsWrite,
    providerPermissions: postsWrite,
    inputSchema: s.requiredObject("The post to delete.", { postId: postIdSchema }),
    outputSchema: postSchema,
  }),
  defineProviderAction(service, {
    name: "get_analytics_overview",
    operationType: "read",
    description:
      "Compare a period with the one before it: views, reach, engagements and followers, by day and by network, with the top posts. Covers every post on the accounts, wherever it was made.",
    requiredScopes: analyticsRead,
    providerPermissions: analyticsRead,
    inputSchema: s.object(
      "The period to read.",
      {
        ...analyticsPeriodFields,
        attribution: s.stringEnum(
          "received, the default, counts what arrived in the period on posts of any age; publish counts the posts published in it.",
          ["received", "publish"],
        ),
        interval: s.stringEnum("How the series is grouped. day when left out.", ["day", "week", "month"]),
      },
      { optional: ["days", "from", "to", "profileId", "timeZone", "attribution", "interval"] },
    ),
    outputSchema: s.looseObject(
      "The period's numbers.",
      {
        from: s.string("The first day."),
        to: s.string("The last day."),
        timeZone: s.string("The time zone the days are in."),
        previous: s.looseRequiredObject("The period it is compared with: as many days, right before.", {
          from: s.string("Its first day."),
          to: s.string("Its last day."),
        }),
        kpis: s.looseRequiredObject("Each main number, now and in the period before.", {
          views: comparedNumberSchema("Views, the main number."),
          reach: comparedNumberSchema("People reached, added up over posts and networks."),
          engagements: comparedNumberSchema("Interactions with the posts, as each network counts them."),
          engagementRate: comparedNumberSchema("Engagements per 100 people reached."),
          posts: s.looseObject(
            "Posts published in the period.",
            {
              value: s.integer("Posts in the period."),
              previous: s.integer("Posts in the period before. Missing when Rizamo does not have all of it."),
            },
            { required: ["value"] },
          ),
          followers: s.looseObject(
            "Followers of every account, added up.",
            {
              value: s.integer("Followers on the period's last day."),
              change: s.integer("Followers gained in the period, net of those lost."),
              previous: s.integer("The change in the period before."),
            },
            { required: [] },
          ),
        }),
        series: s.array(
          "The numbers over time.",
          s.looseObject(
            "One day, week or month. A number Rizamo does not have is missing.",
            {
              date: s.string("The day, or the first day of the week or month."),
              to: s.string("The last day of the week or month."),
              views: s.integer("Views."),
              engagements: s.integer("Engagements."),
              followers: s.integer("Followers at the end of the day."),
            },
            { required: ["date"] },
          ),
        ),
        byNetwork: s.array(
          "The numbers of each network.",
          s.looseObject(
            "One network. A number it does not give is missing.",
            {
              network: s.string("The social network."),
              views: s.integer("Views."),
              engagements: s.integer("Engagements."),
              posts: s.integer("Posts published in the period."),
              followers: s.integer("Followers on the period's last day."),
            },
            { required: ["network", "posts"] },
          ),
        ),
        topPosts: s.array("Up to 10 posts, by views.", postResultSchema),
        notes: s.array(
          "Why a number is missing or partial.",
          s.looseRequiredObject("One note.", {
            accountId: s.nullableString("The account it is about; null for every account."),
            metric: s.nullableString("The number it is about; null for all of them."),
            reason: s.string("The reason."),
          }),
        ),
      },
      { required: ["from", "to", "timeZone", "previous", "kpis", "series", "byNetwork", "topPosts", "notes"] },
    ),
    followUpActions: ["rizamo.list_post_performance"],
  }),
  defineProviderAction(service, {
    name: "list_post_performance",
    operationType: "read",
    description:
      "Rank every post published in a period by its results so far, whether it was made in Rizamo or in a network's own app.",
    requiredScopes: analyticsRead,
    providerPermissions: analyticsRead,
    inputSchema: s.object(
      "The period, order and paging.",
      {
        ...analyticsPeriodFields,
        sort: s.stringEnum("What to rank by. views when left out.", [
          "views",
          "reach",
          "engagements",
          "engagementRate",
          "publishedAt",
        ]),
        order: s.stringEnum("desc, the default, puts the highest first.", ["desc", "asc"]),
        limit: s.integer("Posts per page. 25 when left out.", { minimum: 1, maximum: 100 }),
        offset: s.nonNegativeInteger("How many posts to skip."),
      },
      { optional: ["days", "from", "to", "profileId", "timeZone", "sort", "order", "limit", "offset"] },
    ),
    outputSchema: s.looseRequiredObject("A page of posts with their results.", {
      from: s.string("The first day."),
      to: s.string("The last day."),
      timeZone: s.string("The time zone the days are in."),
      total: s.integer("How many posts the period has."),
      items: s.array("The posts.", postResultSchema),
    }),
  }),
];
