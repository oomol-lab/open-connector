import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "screenshotrun";

const pageUrl = (description: string) =>
  s.string({ format: "uri", pattern: "^https?://", maxLength: 2048, description });
const selector = (description: string) => s.nonEmptyString(description, { maxLength: 500 });
const hiddenSelectors = s.stringArray("CSS selectors of elements to hide before the page is read, at most 20.", {
  minItems: 1,
  maxItems: 20,
  itemDescription: "A CSS selector.",
});
const delay = s.integer("Extra seconds to wait after the page has loaded. Defaults to 0.", { minimum: 0, maximum: 10 });
const waitForSelector = selector("A CSS selector to wait for, up to 10 seconds, before the page is read.");
const blockAds = s.boolean("Block ads and trackers. Needs the Starter plan or higher. Defaults to false.");

export const screenshotrunActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "capture_screenshot",
    operationType: "write",
    description:
      "Capture a public web page as an image or PDF and return it as a file. Each new capture uses one screenshot of the monthly quota.",
    inputSchema: s.actionInput(
      {
        url: pageUrl("The public http or https URL of the page to capture."),
        format: s.stringEnum("The output format. Defaults to png. pdf needs the Starter plan or higher.", [
          "png",
          "jpeg",
          "webp",
          "avif",
          "tiff",
          "pdf",
        ]),
        quality: s.integer("The compression quality for jpeg, webp and avif output. Defaults to 80.", {
          minimum: 1,
          maximum: 100,
        }),
        full_page: s.boolean(
          "Capture the whole scrollable page instead of the visible part. PDF output always covers the whole page. Defaults to false.",
        ),
        width: s.integer("The viewport width in pixels. Defaults to 1920.", { minimum: 320, maximum: 3840 }),
        height: s.integer("The viewport height in pixels. Defaults to 1080.", { minimum: 200, maximum: 2160 }),
        device: s.stringEnum(
          "The device to emulate. mobile and tablet need the Starter plan or higher. Defaults to desktop.",
          ["desktop", "mobile", "tablet"],
        ),
        retina: s.boolean(
          "Render at twice the pixel density. Needs the Starter plan or higher, and a width of at most 1920 together with full_page. Defaults to false.",
        ),
        dark_mode: s.boolean(
          "Ask the page for its dark color scheme. Needs the Pro plan or higher. Defaults to false.",
        ),
        selector: selector(
          "A CSS selector. Only the first matching element is captured. When nothing matches, the page is captured instead and the action still succeeds.",
        ),
        hide_selectors: hiddenSelectors,
        wait_for_selector: waitForSelector,
        delay,
        timeout: s.integer("Seconds the page may take to load before the capture fails. Defaults to 30.", {
          minimum: 5,
          maximum: 120,
        }),
        block_cookies: s.boolean("Remove cookie consent banners. Defaults to true."),
        block_ads: blockAds,
        block_chats: s.boolean("Block live chat widgets. Needs the Starter plan or higher. Defaults to false."),
        omit_background: s.boolean("Keep the background transparent in png and webp output. Defaults to false."),
        pdf_page_format: s.stringEnum("The paper size of PDF output. Defaults to A4.", [
          "A3",
          "A4",
          "A5",
          "Letter",
          "Legal",
          "Tabloid",
        ]),
        pdf_landscape: s.boolean("Use landscape orientation for PDF output. Defaults to false."),
        cache_ttl: s.integer(
          "Seconds for which an identical capture may be reused. A reused capture does not use the quota. Defaults to 0, which always captures again.",
          { minimum: 0, maximum: 86_400 },
        ),
      },
      ["url"],
      "The page to capture and how to render it.",
    ),
    outputSchema: s.actionOutput(
      {
        file: s.requiredObject("The capture stored in the local transit file API.", {
          fileId: s.nonEmptyString("The transit file ID, usable as a transit file input of later actions."),
          name: s.string("The file name."),
          mimeType: s.string("The file MIME type, such as image/png or application/pdf."),
          sizeBytes: s.nonNegativeInteger("The file size in bytes."),
          downloadUrl: s.string("The transit download URL."),
        }),
      },
      "The captured file.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_page_markdown",
    operationType: "read",
    description:
      "Read the main content of a public web page as Markdown, without menus, headers and footers. The Free and Starter plans include 20 conversions a month; from the Pro plan up each one uses the monthly quota.",
    inputSchema: s.actionInput(
      {
        url: pageUrl("The public http or https URL of the page to read."),
        scope: s.nonEmptyString(
          "A CSS selector of the block to convert. The main content is used when it is omitted or matches nothing.",
        ),
        hide_selectors: hiddenSelectors,
        wait_for_selector: waitForSelector,
        delay,
        timeout: s.integer("Seconds the page may take to load before the conversion fails. Defaults to 30.", {
          minimum: 5,
          maximum: 60,
        }),
        block_ads: blockAds,
      },
      ["url"],
      "The page to read.",
    ),
    outputSchema: s.looseRequiredObject("The converted page.", {
      meta: s.looseRequiredObject(
        "Facts about the conversion.",
        {
          status: s.integer("The HTTP status of the page. Error pages are converted too, so check that it is 200."),
          took: s.number("The processing time in seconds."),
          tokens: s.integer("The estimated number of tokens in the Markdown."),
          bytes: s.integer("The size of the Markdown in bytes."),
          requests: s.integer("The number of requests counted for the conversion."),
          trial: s.boolean("Whether the conversion used the monthly trial allowance."),
          left: s.integer("The trial conversions left this month. Present only when trial is true."),
        },
        { optional: ["took", "tokens", "bytes", "requests", "trial", "left"] },
      ),
      result: s.looseRequiredObject(
        "The content of the page.",
        {
          url: s.string("The final URL after redirects."),
          title: s.nullableString("The page title."),
          markdown: s.string("The page content as Markdown, with absolute links."),
          word_count: s.integer("The number of words."),
          links: s.integer("The number of links."),
          images: s.integer("The number of images."),
          source: s.string("The part of the page that was converted: scope, article or page."),
        },
        { optional: ["title", "word_count", "links", "images", "source"] },
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description: "Get the ScreenshotRun account with its plan, limits and subscription status.",
    inputSchema: s.actionInput({}, [], "No input is needed."),
    outputSchema: s.looseRequiredObject(
      "The account that owns the API key.",
      {
        id: s.integer("The account ID."),
        name: s.string("The account name."),
        email: s.string("The account email address."),
        plan: s.nullable(
          s.looseObject("The current plan, or null.", {
            name: s.string("The plan name."),
            slug: s.string("The plan identifier, such as free, starter or pro."),
            screenshots_per_month: s.integer("The screenshots included in a month."),
            rate_limit_per_minute: s.integer("The API requests allowed per minute."),
          }),
        ),
        subscription: s.nullable(
          s.looseObject("The paid subscription, or null.", {
            status: s.string("The status: active, cancelled, past_due, trialing or paused."),
            current_period_end: s.nullableString("The end of the current billing period as an ISO 8601 time."),
          }),
        ),
      },
      { optional: ["name", "email", "plan", "subscription"] },
    ),
  }),
  defineProviderAction(service, {
    name: "get_usage",
    operationType: "read",
    description:
      "Get the screenshots used and left in the current billing period. Check it before capturing many pages.",
    inputSchema: s.actionInput({}, [], "No input is needed."),
    outputSchema: s.looseRequiredObject(
      "The usage of the current billing period.",
      {
        screenshots_used: s.integer("The screenshots taken in this period."),
        screenshots_limit: s.integer("The screenshots included in this period."),
        screenshots_remaining: s.integer("The screenshots left in this period."),
        usage_percentage: s.number("The used share of the limit, from 0 to 100."),
        period_start: s.string("The start of the period as an ISO 8601 time."),
        period_end: s.string("The end of the period as an ISO 8601 time."),
        days_remaining: s.number("The days left in the period."),
        avg_daily_usage: s.number("The average number of screenshots a day."),
        projected_usage: s.number("The expected number of screenshots by the end of the period."),
      },
      {
        optional: [
          "usage_percentage",
          "period_start",
          "period_end",
          "days_remaining",
          "avg_daily_usage",
          "projected_usage",
        ],
      },
    ),
  }),
];
