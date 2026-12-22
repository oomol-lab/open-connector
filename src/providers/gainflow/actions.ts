import type { ActionDefinition, JsonSchema } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "gainflow";

const alertConditions = ["any_change", "number_up", "number_down", "appears", "disappears"] as const;
const thresholdOperators = ["lt", "lte", "gt", "gte"] as const;

const pageUrlSchema = s.string({ format: "uri", maxLength: 2048, description: "The public page URL." });
const countrySchema = s.string({
  pattern: "^[A-Z]{2}$",
  description: "Two-letter country code to read the page from, such as `US` or `DE`.",
});
const monitorIdSchema = s.uuid("The monitor ID.");
const intervalSchema = s.integer({
  minimum: 300,
  maximum: 604800,
  description: "Seconds between checks, from 5 minutes to 7 days. Shorter intervals use more credits.",
});
const pageLimitSchema = s.integer({ minimum: 1, maximum: 100, description: "Items per page. Defaults to 50." });
const cursorSchema = s.nonEmptyString("The `next_cursor` value from the previous page.");

const requestMetaSchema = s.looseObject("Request details, including the credits it used.", {
  request_id: s.string("The Gainflow request ID."),
  fetched_at: s.string("When the data was read."),
  cached: s.boolean("Whether the data came from the cache."),
  credits_used: s.integer("Credits charged for this request."),
  credits_remaining: s.integer("Credits left on the account."),
});

const linkSchema = s.looseRequiredObject(
  "One link.",
  { url: s.string("The link URL."), text: s.string("The link text.") },
  { optional: ["text"] },
);

const watchedPartSchema = s.object(
  "One element of the page to watch.",
  {
    key: s.string({
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-zA-Z0-9._-]+$",
      description: "A stable key for the element, such as `pro_price`.",
    }),
    label: s.string({ minLength: 1, maxLength: 120, description: "The name shown in alerts." }),
    selector: s.string({ minLength: 1, maxLength: 512, description: "The CSS selector of the element." }),
    alert: s.boolean("Whether a change of this element sends an alert. Defaults to true."),
  },
  { optional: ["alert"] },
);

const thresholdSchema = s.object(
  "Alert only when a watched number crosses this value.",
  {
    op: s.stringEnum("How to compare the watched number with `value`.", thresholdOperators),
    value: s.number("The value to compare with."),
    part_key: s.string({
      minLength: 1,
      maxLength: 64,
      description: "The watched part to compare. Needed when the monitor watches more than one.",
    }),
    currency: s.string({ minLength: 1, maxLength: 16, description: "The expected currency, such as `USD`." }),
  },
  { optional: ["part_key", "currency"] },
);

/** Fields that say what to watch. The preview and the saved monitor accept the same ones. */
const monitorTargetProperties: Record<string, JsonSchema> = {
  url: pageUrlSchema,
  prompt: s.string({
    minLength: 1,
    maxLength: 1000,
    description:
      "What to watch and when to alert, in plain language, such as `Alert when the Pro plan price changes`. Gainflow picks the page elements itself when `parts` is omitted.",
  }),
  name: s.string({ minLength: 1, maxLength: 120, description: "A name for the monitor." }),
  interval_sec: intervalSchema,
  parts: s.array("Exact page elements to watch, instead of letting Gainflow pick them.", watchedPartSchema, {
    minItems: 1,
    maxItems: 30,
  }),
  when: s.stringEnum("Which kind of change sends an alert.", alertConditions),
  threshold: thresholdSchema,
  country: countrySchema,
};

const destinationProperties: Record<string, JsonSchema> = {
  webhook_id: s.uuid("The ID of a webhook from the Gainflow account that receives the changes."),
  destination_ids: s.array(
    "IDs of alert destinations from the Gainflow account, such as an email address or a Slack channel.",
    s.uuid("One destination ID."),
    { maxItems: 5 },
  ),
};

const observedSchema = s.nullable(
  s.looseObject("The values the monitor currently sees, or null before the first check.", {
    values: s.array(
      "The watched values.",
      s.looseRequiredObject("One watched value.", {
        key: s.string("The value key."),
        label: s.string("The value name."),
        value: s.string("The value as shown on the page."),
      }),
    ),
    text_preview: s.nullableString("A short excerpt of the page text when no single values are watched."),
  }),
);

const monitorProperties: Record<string, JsonSchema> = {
  id: s.string("The monitor ID."),
  name: s.nullableString("The monitor name."),
  url: s.string("The watched page."),
  status: s.string("`active` or `paused`."),
  baseline_status: s.string("Whether the first version of the page is `pending`, `ready` or `failed`."),
  interval_sec: s.integer("Seconds between checks."),
  prompt: s.nullableString("The plain-language alert instructions."),
  last_checked_at: s.nullableString("When the page was last checked."),
  next_run_at: s.string("When the next check is due."),
  created_at: s.string("When the monitor was created."),
  estimated_credits_per_month: s.integer("Expected credits per month at this interval."),
  observed: observedSchema,
};
const monitorOptionalFields = ["estimated_credits_per_month"];
const monitorSchema = s.looseRequiredObject("One monitor.", monitorProperties, { optional: monitorOptionalFields });

const paginationProperties: Record<string, JsonSchema> = {
  has_more: s.boolean("Whether another page exists."),
  next_cursor: s.nullableString("The cursor of the next page, or null."),
};

export const gainflowActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account_balance",
    description: "Show the plan and the credits left on the Gainflow account. Free.",
    operationType: "read",
    inputSchema: s.actionInput({}),
    outputSchema: s.looseRequiredObject("The account balance.", {
      account_id: s.string("The account ID."),
      plan: s.string("The current plan."),
      status: s.string("`active` or `suspended`."),
      available_credits: s.integer("Credits that can be spent now."),
      reserved_credits: s.integer("Credits held for running jobs."),
    }),
  }),
  defineProviderAction(service, {
    name: "scrape_url",
    description:
      "Read one web page or PDF as Markdown, HTML, links or images, or pull out chosen fields with a prompt or a JSON Schema.",
    operationType: "read",
    inputSchema: s.actionInput(
      {
        url: pageUrlSchema,
        formats: s.array(
          "The outputs to return. Defaults to Markdown.",
          s.stringEnum("One output format.", ["markdown", "html", "links", "images"]),
          { minItems: 1, uniqueItems: true },
        ),
        only_main_content: s.boolean("Leave out navigation, headers and footers. Defaults to true."),
        max_tokens: s.integer({
          minimum: 100,
          maximum: 200000,
          description: "Cut the Markdown to about this many tokens, at the end of a paragraph or section.",
        }),
        extract: s.requireAnyProperty(
          s.object(
            "Return structured fields in `data.extracted`. Costs extra credits.",
            {
              prompt: s.string({ minLength: 1, maxLength: 2000, description: "Which fields to extract." }),
              schema: s.unknownObject("The JSON Schema of the result."),
            },
            { optional: ["prompt", "schema"] },
          ),
          ["prompt", "schema"],
        ),
        render_js: s.boolean("Always render the page in a browser. By default Gainflow decides from the page."),
        wait_for_selector: s.string({
          minLength: 1,
          maxLength: 256,
          description: "Wait until this CSS selector appears before reading the page.",
        }),
        country: countrySchema,
        max_age_sec: s.integer({
          minimum: 0,
          maximum: 604800,
          description: "Accept a cached copy up to this many seconds old. Defaults to 24 hours; 0 reads the live page.",
        }),
        timeout_ms: s.integer({
          minimum: 1000,
          maximum: 60000,
          description: "Time limit for loading the page in milliseconds. Defaults to 15000.",
        }),
      },
      ["url"],
    ),
    outputSchema: s.actionOutput({
      data: s.looseRequiredObject(
        "The page.",
        {
          url: s.string("The requested URL."),
          final_url: s.string("The URL after redirects."),
          title: s.string("The page title."),
          markdown: s.string("The page as Markdown."),
          html: s.string("The page as cleaned HTML."),
          links: s.array("Links on the page.", linkSchema),
          images: s.array(
            "Images on the page.",
            s.looseRequiredObject(
              "One image.",
              { url: s.string("The image URL."), alt: s.string("The alternative text.") },
              { optional: ["alt"] },
            ),
          ),
          extracted: s.unknown("The fields requested with `extract`."),
        },
        { optional: ["title", "markdown", "html", "links", "images", "extracted"] },
      ),
      meta: requestMetaSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "search_web",
    description: "Search the web and return pages with an excerpt that answers the query.",
    operationType: "read",
    followUpActions: ["gainflow.scrape_url"],
    inputSchema: s.actionInput(
      {
        query: s.string({ minLength: 1, maxLength: 500, description: "The search query." }),
        limit: s.integer({ minimum: 1, maximum: 20, description: "Number of results. Defaults to 5." }),
        country: s.string({ pattern: "^[A-Z]{2}$", description: "Two-letter country code. Defaults to `US`." }),
        language: s.string({ pattern: "^[a-z]{2}$", description: "Two-letter language code, such as `en`." }),
        include_domains: s.stringArray("Return only results from these domains.", { maxItems: 20 }),
        exclude_domains: s.stringArray("Leave out results from these domains.", { maxItems: 20 }),
        freshness: s.stringEnum("Return only pages from this period.", ["day", "week", "month", "year"]),
        category: s.stringEnum("Search one kind of source.", ["news", "research", "developer", "pdf"]),
      },
      ["query"],
    ),
    outputSchema: s.actionOutput({
      data: s.looseRequiredObject("The search results.", {
        query: s.string("The query."),
        results: s.array(
          "Results, best first.",
          s.looseRequiredObject(
            "One result.",
            {
              position: s.integer("The rank, starting at 1."),
              title: s.string("The page title."),
              url: s.string("The page URL."),
              snippet: s.string("The matching excerpt as Markdown."),
              published_at: s.nullableString("The publication date, when known."),
            },
            { optional: ["published_at"] },
          ),
        ),
      }),
      meta: requestMetaSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "map_site",
    description: "List the URLs of a website, found through its sitemaps and page links.",
    operationType: "read",
    followUpActions: ["gainflow.scrape_url"],
    inputSchema: s.actionInput(
      {
        url: pageUrlSchema,
        search: s.string({ minLength: 1, maxLength: 200, description: "Return only URLs that match these words." }),
        limit: s.integer({ minimum: 1, maximum: 5000, description: "Maximum number of URLs. Defaults to 100." }),
        include_subdomains: s.boolean("Also return URLs on subdomains. Defaults to false."),
      },
      ["url"],
    ),
    outputSchema: s.actionOutput({
      data: s.looseRequiredObject("The site map.", {
        url: s.string("The requested URL."),
        links: s.array("The URLs found.", linkSchema),
      }),
      meta: requestMetaSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "lookup_brand",
    description:
      "Get a company's logos, colors, fonts, social links and company details from its domain, website or work email, with an optional business check that adds industry codes, policies and sanctions screening.",
    operationType: "read",
    inputSchema: s.requireExactlyOneProperty(
      s.actionInput({
        domain: s.string({ minLength: 3, maxLength: 253, description: "The company domain, such as `stripe.com`." }),
        url: s.string({ format: "uri", maxLength: 2048, description: "Any page on the company website." }),
        email: s.email("A work email address. Only its domain is used.", { maxLength: 254 }),
        include: s.array(
          "Extra sections: `styleguide` for design tokens, `kyb` for the business check. Defaults to `styleguide`.",
          s.stringEnum("One section.", ["styleguide", "kyb"]),
          { uniqueItems: true },
        ),
        max_age_sec: s.integer({
          minimum: 0,
          maximum: 2592000,
          description:
            "Accept a cached profile up to this many seconds old. Defaults to 30 days, or 24 hours with `kyb`; 0 reads the live site.",
        }),
      }),
      ["domain", "url", "email"],
    ),
    outputSchema: s.actionOutput({
      data: s.looseRequiredObject(
        "The brand profile.",
        {
          domain: s.string("The company domain."),
          url: s.string("The page the profile was read from."),
          name: s.nullableString("The company name."),
          description: s.nullableString("A short description."),
          logos: s.array(
            "Logos and icons.",
            s.looseRequiredObject(
              "One logo.",
              {
                url: s.string("The image URL."),
                type: s.string("`logo`, `icon` or `og_image`."),
                mode: s.string("The background the logo is made for."),
              },
              { optional: ["mode"] },
            ),
          ),
          colors: s.array(
            "Brand colors.",
            s.looseRequiredObject("One color.", {
              hex: s.string("The HEX value."),
              role: s.string("`primary`, `accent`, `background` or `detected`."),
            }),
          ),
          fonts: s.array(
            "Fonts used on the website.",
            s.looseRequiredObject("One font.", { family: s.string("The font family.") }),
          ),
          social_links: s.record("Social profile URLs by network.", s.string("The profile URL.")),
          company: s.unknownObject("The legal name, founding year, city and country, when found."),
          styleguide: s.unknownObject("Design tokens, when `styleguide` is included."),
          kyb: s.nullable(s.unknownObject("The business check, when `kyb` is included.")),
        },
        { optional: ["company", "styleguide", "kyb"] },
      ),
      meta: requestMetaSchema,
    }),
  }),
  defineProviderAction(service, {
    name: "preview_monitor",
    description:
      "Show what a monitor would watch on a page, the values it sees now, a sample alert and the monthly credits, without saving anything.",
    operationType: "read",
    followUpActions: ["gainflow.create_monitor"],
    inputSchema: s.actionInput(monitorTargetProperties, ["url"]),
    outputSchema: s.looseRequiredObject("The preview.", {
      url: s.string("The requested page."),
      title: s.nullableString("The page title."),
      proposed_monitor: s.unknownObject("The settings Gainflow would use."),
      observed: s.unknownObject("The values on the page now."),
      example_alert: s.looseRequiredObject("A sample alert.", {
        subject: s.string("The alert title."),
        summary: s.string("The alert text."),
      }),
      warnings: s.array("Things to check before saving.", s.string("One warning.")),
      estimated_credits_per_check: s.integer("Credits per check."),
      estimated_credits_per_month: s.integer("Credits per month at this interval."),
    }),
  }),
  defineProviderAction(service, {
    name: "create_monitor",
    description:
      "Start watching a page on a schedule. Changes can be read with list_monitor_events, or sent to a webhook or destination already set up in the Gainflow account. Uses credits on every check until it is paused or deleted.",
    operationType: "write",
    followUpActions: ["gainflow.get_monitor", "gainflow.list_monitor_events", "gainflow.delete_monitor"],
    inputSchema: s.actionInput({ ...monitorTargetProperties, ...destinationProperties }, ["url"]),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "list_monitors",
    description: "List the monitors in the Gainflow account.",
    operationType: "read",
    inputSchema: s.actionInput({ limit: pageLimitSchema, cursor: cursorSchema }),
    outputSchema: s.actionOutput({ data: s.array("The monitors.", monitorSchema), ...paginationProperties }),
  }),
  defineProviderAction(service, {
    name: "get_monitor",
    description: "Get one monitor with its status and the values it last saw.",
    operationType: "read",
    inputSchema: s.actionInput({ monitor_id: monitorIdSchema }, ["monitor_id"]),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "update_monitor",
    description: "Pause, resume or rename a monitor, or change its schedule, alert rule or destinations.",
    operationType: "write",
    inputSchema: s.object(
      "Action input.",
      {
        monitor_id: monitorIdSchema,
        status: s.stringEnum("`paused` stops the checks, `active` resumes them.", ["active", "paused"]),
        name: s.nullable(
          s.string({ minLength: 1, maxLength: 120, description: "The new name, or null to remove it." }),
        ),
        prompt: s.nullable(
          s.string({
            minLength: 1,
            maxLength: 1000,
            description: "New alert instructions in plain language, or null to remove them.",
          }),
        ),
        interval_sec: intervalSchema,
        when: s.stringEnum("Which kind of change sends an alert.", alertConditions),
        threshold: s.nullable(s.describe(thresholdSchema, "A new alert threshold, or null to remove it.")),
        ...destinationProperties,
        webhook_id: s.nullable(
          s.uuid("The ID of a webhook from the Gainflow account, or null to detach the current one."),
        ),
      },
      { required: ["monitor_id"], minProperties: 2 },
    ),
    outputSchema: monitorSchema,
  }),
  defineProviderAction(service, {
    name: "delete_monitor",
    description: "Delete a monitor together with its recorded changes. This cannot be undone.",
    operationType: "destructive",
    inputSchema: s.actionInput({ monitor_id: monitorIdSchema }, ["monitor_id"]),
    outputSchema: s.looseRequiredObject("The result.", {
      deleted: s.boolean("Whether the monitor was deleted."),
      monitor_id: s.string("The monitor ID."),
    }),
  }),
  defineProviderAction(service, {
    name: "run_monitor",
    description: "Check a monitored page now instead of waiting for the next scheduled check.",
    operationType: "write",
    followUpActions: ["gainflow.list_monitor_events"],
    inputSchema: s.actionInput({ monitor_id: monitorIdSchema }, ["monitor_id"]),
    outputSchema: s.looseRequiredObject("The queued check.", {
      monitor_id: s.string("The monitor ID."),
      status: s.string("`queued`."),
      slot_at: s.string("The time the check is recorded under."),
    }),
  }),
  defineProviderAction(service, {
    name: "list_monitor_events",
    description: "List what a monitor recorded, newest first: the first version, each change and failed checks.",
    operationType: "read",
    inputSchema: s.actionInput({ monitor_id: monitorIdSchema, limit: pageLimitSchema, cursor: cursorSchema }, [
      "monitor_id",
    ]),
    outputSchema: s.actionOutput({
      data: s.array(
        "The events.",
        s.looseRequiredObject(
          "One event.",
          {
            id: s.string("The event ID."),
            change_type: s.string("`baseline`, `changed`, `part_missing`, `healed` or `error`."),
            diff_summary: s.nullable(s.unknownObject("What changed.")),
            changed: s.array("Keys of the values that changed.", s.string("One key.")),
            created_at: s.string("When the event was recorded."),
          },
          { optional: ["changed"] },
        ),
      ),
      ...paginationProperties,
    }),
  }),
];
