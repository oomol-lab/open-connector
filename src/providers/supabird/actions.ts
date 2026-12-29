import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "supabird";

const jobLifecycle = (startAction: string) => ({
  startActionId: `supabird.${startAction}`,
  statusActionId: "supabird.get_job",
});

const socialSetSchema = s.nonWhitespaceString(
  "Social set name, ID, or one of its handles, from list_social_sets. Omit to read every set, or to write to the default set.",
);

const writeSocialSetSchema = s.describe(
  socialSetSchema,
  "Social set name, ID, or one of its handles, from list_social_sets. Required when the account has several sets.",
);

const postIdSchema = s.nonWhitespaceString("SupaBird post or draft ID.", { maxLength: 200 });

const networksSchema = s.array(
  'Networks to post to. Defaults to X only. "all" means the networks of the social set that are on for new posts.',
  s.stringEnum("Network.", ["x", "linkedin", "threads", "bluesky", "instagram", "tiktok", "facebook", "all"]),
  { minItems: 1 },
);

const platformTextsSchema = s.object(
  "Text to use on one network instead of the shared text.",
  Object.fromEntries(
    ["x", "linkedin", "threads", "bluesky", "instagram", "tiktok", "facebook"].map((network): [string, JsonSchema] => [
      network,
      s.string(`Text for ${network}.`),
    ]),
  ),
  { optional: ["x", "linkedin", "threads", "bluesky", "instagram", "tiktok", "facebook"] },
);

const tiktokSchema = s.object(
  "TikTok settings, required when posting to TikTok. Ask the user for them; never choose them yourself.",
  {
    privacy: s.stringEnum("Who can see the video.", [
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "FOLLOWER_OF_CREATOR",
      "SELF_ONLY",
    ]),
    music_consent: s.literal(true, { description: "The user agreed to TikTok's Music Usage Confirmation." }),
    commercial: s.stringEnum("Commercial content disclosure.", ["none", "your_brand", "branded_content"]),
    ai_generated: s.boolean("Whether the content is AI generated."),
  },
  { optional: ["commercial", "ai_generated"] },
);

const contentProperties: Record<string, JsonSchema> = {
  text: s.string("Post text. Give either text or thread.", { minLength: 1, maxLength: 25_000 }),
  thread: s.array("Thread parts in order. Give either text or thread.", s.string("One part.", { minLength: 1 }), {
    minItems: 1,
    maxItems: 25,
  }),
  networks: networksSchema,
  platform_texts: platformTextsSchema,
  media_urls: s.array(
    "Public image addresses to attach, in order.",
    s.string("Public HTTPS image address.", { format: "uri", pattern: "^https://" }),
    { minItems: 1, maxItems: 20 },
  ),
  social_set: writeSocialSetSchema,
  threads_topic_tag: s.string("Threads topic tag, without #.", { minLength: 1, maxLength: 50 }),
};

const timeProperties: Record<string, JsonSchema> = {
  scheduled_at: s.dateTime(
    "Future time to publish, in ISO 8601 with a time zone, at most a year ahead. Give either scheduled_at or next_slot.",
  ),
  next_slot: s.literal(true, {
    description: "Publish at the next free posting slot within 8 days. Give either scheduled_at or next_slot.",
  }),
};

const listInputSchema = (maximum: number): JsonSchema =>
  s.object(
    "Which page to read.",
    {
      social_set: socialSetSchema,
      limit: s.integer("Posts per page.", { minimum: 1, maximum }),
      cursor: s.nonWhitespaceString("next_cursor from the previous page."),
    },
    { optional: ["social_set", "limit", "cursor"] },
  );

const listOutputSchema = (description: string, item: JsonSchema): JsonSchema =>
  s.looseRequiredObject(description, {
    data: s.array("Posts, newest first.", item),
    has_more: s.boolean("Whether another page exists."),
    next_cursor: s.nullableString("Cursor of the next page."),
  });

const postProperties: Record<string, JsonSchema> = {
  id: s.string("Post ID."),
  text: s.string("Post text. For a thread, the first post."),
  social_set: s.nullable(s.looseObject("Social set of the post. Null when the account has one set.")),
};

const publicUrlsSchema = s.array(
  "Public URLs of the post.",
  s.looseObject("Public URL on one network.", {
    network: s.string("Network."),
    url: s.string("Public address of the post."),
    status: s.string("Status on that network."),
  }),
);

const waitingForUrlSchema = s.array("Networks the post went out on whose URL is not known yet.", s.string("Network."));

const scheduledPostSchema = s.looseObject("A scheduled post.", {
  ...postProperties,
  status: s.string("scheduled, scheduled_not_confirmed, or posted for a scheduled repost."),
  kind: s.string("post or repost."),
  scheduled_at: s.nullableString("Scheduled time."),
  networks: s.array("Networks it posts to.", s.string("Network.")),
});

const publishedPostSchema = s.looseObject("A published post.", {
  ...postProperties,
  posted_at: s.nullableString("Publishing time."),
  published_urls: publicUrlsSchema,
  waiting_for_url: waitingForUrlSchema,
});

const postSchema = s.looseObject("A post.", {
  ...postProperties,
  status: s.nullableString("Post status, for example scheduled, posted, draft, or unscheduled."),
  scheduled_at: s.nullableString("Scheduled time."),
  posted_at: s.nullableString("Publishing time."),
  urls: s.array(
    "Every network the post goes to.",
    s.looseObject("One network.", {
      network: s.string("Network."),
      status: s.string("Status on that network."),
      url: s.nullableString("Public address, once it is known."),
      error: s.nullableString("Why it failed on that network."),
    }),
  ),
  published_urls: publicUrlsSchema,
  waiting_for_url: waitingForUrlSchema,
});

const draftSchema = s.looseObject("A draft.", {
  id: s.string("Draft ID."),
  content: s.string("Draft text."),
  schedulable: s.boolean("Whether schedule_draft can schedule it."),
});

const scheduleResultSchema = s.looseObject(
  "The scheduled post, or a job_id and status when SupaBird is still working. Then check get_job instead of scheduling again.",
  {
    id: s.string("Post ID."),
    status: s.string("scheduled, or running for a job."),
    scheduled_at: s.nullableString("Scheduled time."),
    job_id: s.string("Job to check with get_job."),
  },
);

export const supabirdActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description: "Check the connection and get the SupaBird account behind the API key.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.looseObject("SupaBird account.", {
      name: s.nullableString("Account name."),
      plan: s.nullableString("Plan of the account."),
      social_sets_count: s.integer("Number of social sets."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_social_sets",
    operationType: "read",
    description: "List social sets and the social accounts connected to each.",
    inputSchema: s.object("No input is required.", {}),
    outputSchema: s.looseRequiredObject("Social sets.", {
      data: s.array(
        "Social sets.",
        s.looseObject("Social set.", {
          id: s.string("Social set ID."),
          name: s.string("Social set name."),
          is_default: s.boolean("Whether this is the default set."),
          can_post: s.boolean("Whether the set can post."),
          socials: s.array("Connected social accounts.", s.looseObject("Social account.")),
        }),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "list_scheduled_posts",
    operationType: "read",
    description: "List posts that are waiting to be published.",
    inputSchema: listInputSchema(100),
    outputSchema: listOutputSchema("A page of scheduled posts.", scheduledPostSchema),
  }),
  defineProviderAction(service, {
    name: "list_published_posts",
    operationType: "read",
    description: "List published posts with their public URLs.",
    inputSchema: listInputSchema(25),
    outputSchema: listOutputSchema("A page of published posts.", publishedPostSchema),
  }),
  defineProviderAction(service, {
    name: "list_drafts",
    operationType: "read",
    description: "List drafts that are not scheduled.",
    inputSchema: listInputSchema(50),
    outputSchema: listOutputSchema("A page of drafts.", draftSchema),
  }),
  defineProviderAction(service, {
    name: "get_post",
    operationType: "read",
    description: "Get one post with its status and its public URL on every network.",
    inputSchema: s.requiredObject("Post to look up.", { id: postIdSchema }),
    outputSchema: postSchema,
  }),
  defineProviderAction(service, {
    name: "create_draft",
    operationType: "write",
    description:
      "Save a draft in SupaBird. Nothing is published or scheduled. This is the right choice unless the user asked to schedule.",
    inputSchema: s.requireExactlyOneProperty(
      s.object(
        "Draft to save.",
        {
          ...contentProperties,
          social_set: s.describe(
            socialSetSchema,
            "Social set name, ID, or one of its handles, from list_social_sets. Defaults to the default set.",
          ),
        },
        { optional: Object.keys(contentProperties) },
      ),
      ["text", "thread"],
    ),
    outputSchema: draftSchema,
  }),
  defineProviderAction(service, {
    name: "schedule_post",
    operationType: "write",
    description:
      "Schedule a new post to be published publicly on the user's social accounts. Only use it when the user asked to schedule; otherwise use create_draft. If the call ends without an answer, check list_scheduled_posts before sending it again.",
    followUpActions: ["supabird.get_job"],
    asyncLifecycle: jobLifecycle("schedule_post"),
    inputSchema: s.object(
      "Post to schedule.",
      { ...contentProperties, ...timeProperties, tiktok: tiktokSchema },
      {
        optional: [...Object.keys(contentProperties), ...Object.keys(timeProperties), "tiktok"],
        allOf: [
          { oneOf: [{ required: ["text"] }, { required: ["thread"] }] },
          { oneOf: [{ required: ["scheduled_at"] }, { required: ["next_slot"] }] },
        ],
      },
    ),
    outputSchema: scheduleResultSchema,
  }),
  defineProviderAction(service, {
    name: "schedule_draft",
    operationType: "write",
    description:
      "Schedule an existing draft to be published publicly. The draft keeps its text, media, and social set. Only use it when the user asked to schedule.",
    followUpActions: ["supabird.get_job"],
    asyncLifecycle: jobLifecycle("schedule_draft"),
    inputSchema: s.requireExactlyOneProperty(
      s.object(
        "Draft to schedule.",
        {
          id: postIdSchema,
          ...timeProperties,
          networks: s.describe(networksSchema, "Networks to post to. Defaults to the networks saved with the draft."),
          platform_texts: platformTextsSchema,
          threads_topic_tag: contentProperties.threads_topic_tag!,
          tiktok: tiktokSchema,
        },
        { required: ["id"] },
      ),
      ["scheduled_at", "next_slot"],
    ),
    outputSchema: scheduleResultSchema,
  }),
  defineProviderAction(service, {
    name: "unschedule_post",
    operationType: "write",
    description:
      "Cancel a scheduled post on every network. A post that has not gone out moves back to drafts; a scheduled repost is cancelled.",
    inputSchema: s.requiredObject("Scheduled post to cancel.", { id: postIdSchema }),
    outputSchema: s.looseObject("Result of the cancellation.", {
      id: s.string("Post ID."),
      status: s.nullableString("Status after the cancellation."),
      previous_scheduled_at: s.nullableString("Time it was scheduled for."),
      message: s.string("What happened."),
    }),
  }),
  defineProviderAction(service, {
    name: "get_job",
    operationType: "read",
    description: "Get the status of a job that schedule_post or schedule_draft returned. Jobs are kept for one hour.",
    inputSchema: s.requiredObject("Job to look up.", { job_id: s.nonWhitespaceString("Job ID.", { maxLength: 200 }) }),
    outputSchema: s.looseObject("Job status.", {
      id: s.string("Job ID."),
      status: s.stringEnum("Job status.", ["running", "completed", "failed"]),
      http_status: s.integer("HTTP status of the finished request."),
      result: s.unknown("Result of a completed job."),
      error: s.string("Why the job failed."),
    }),
  }),
];
