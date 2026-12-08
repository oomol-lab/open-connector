import type { JsonSchema } from "../../core/types.ts";

import { jsonSchema as s } from "../../core/json-schema.ts";

export const queryOutput: JsonSchema = s.looseRequiredObject("Query details.", {
  query_id: s.string("Query ID used to fetch status and results."),
  query: s.string("Submitted question with leading and trailing whitespace trimmed."),
  targets: s.array("Deduplicated list of target IDs.", s.string("A target ID.")),
  status: s.string(
    "Starts as pending, then transitions permanently to completed (all tasks reached done, failed, or unavailable), timeout (deadline passed first), or failed (could not be queued; see error).",
  ),
  error: s.nullable(s.string("Failure reason when status is failed.")),
  created_at: s.integer("When the query was accepted. Unix timestamp in milliseconds."),
  updated_at: s.integer("Last update timestamp. Unix timestamp in milliseconds."),
  deadline_at: s.nullable(
    s.integer(
      "Cutoff timestamp when unfinished tasks time out, roughly 6 hours after submission. null until queued. Unix timestamp in milliseconds.",
    ),
  ),
  finished_at: s.nullable(s.integer("When the query left pending. Unix timestamp in milliseconds.")),
  credits_held: s.number("Credits reserved while the query is pending. Resets to 0 once finalized."),
  credits_charged: s.nullable(s.number("Total credits billed. null while pending; only done tasks are charged.")),
  callback: s.looseRequiredObject("Callback delivery status.", {
    url: s.nullable(s.string("callback_url provided on submission.")),
    status: s.string("none (no callback_url provided), pending, sent, or failed (delivery abandoned)."),
    attempts: s.integer("Number of delivery attempts made."),
    sent_at: s.nullable(s.integer("When the callback was delivered. Unix timestamp in milliseconds.")),
    error: s.nullable(s.string("Failure reason from the latest attempt.")),
  }),
  tasks: s.array(
    "One task per target. May be empty immediately after submission while the query is being queued.",
    s.looseRequiredObject("One tasks entry.", {
      task_id: s.string("Task ID."),
      target: s.string("ID of the target this task runs on, such as doubao-app."),
      platform: s.string("Platform part of the target ID, such as doubao."),
      surface: s.string(
        "Surface part of the target ID. Either app (the platform's Android app) or web (the platform's web version).",
      ),
      status: s.string("queued or running while in progress; ends as done, failed, or unavailable."),
      error: s.nullable(
        s.string(
          "Human-readable reason when status is failed or unavailable. Free-form text; do not parse or match on it.",
        ),
      ),
      result: s.nullable(
        s.looseRequiredObject("Answer payload. null until status is done.", {
          answer_markdown: s.string("Full answer in Markdown. Never empty."),
          reasoning: s.nullable(
            s.string("Reasoning text shown before the answer, or null if not shown or unavailable."),
          ),
          citations: s.nullable(
            s.array(
              "Sources cited by the target, in display order. [] means none were cited; null means unavailable.",
              s.looseRequiredObject("One citations entry.", {
                position: s.integer("1-based index in the target's source list, unique per result."),
                url: s.string("Absolute http(s) URL of the source, returned verbatim."),
                title: s.nullable(s.string("Page title displayed by the target.")),
                site_name: s.nullable(s.string("Publisher name displayed by the target, or null if not shown.")),
                domain: s.string("Lowercase source hostname without port. Retains subdomains, including www."),
                snippet: s.nullable(s.string("Page snippet displayed by the target.")),
                cited_in_answer: s.nullable(
                  s.boolean(
                    "true if referenced inline in the answer; false if listed only in sources; null if indistinguishable for this target.",
                  ),
                ),
              }),
            ),
          ),
          products: s.nullable(
            s.array(
              "Product cards shown with the answer, in display order. Uses the same [] and null semantics as citations.",
              s.looseRequiredObject("One products entry.", {
                product_id: s.nullable(s.string("Product ID assigned by the shopping platform.")),
                name: s.string("Product name shown on the card."),
                brand: s.nullable(s.string("Brand name.")),
                url: s.nullable(
                  s.string("Destination link of the card. May be an app deep link rather than an http(s) URL."),
                ),
                image_url: s.nullable(s.string("Product image URL.")),
                store: s.nullable(s.string("Store selling the product.")),
                price_text: s.nullable(
                  s.string(
                    "Raw price text shown on the card. Returned as a string because values may be masked or ranges.",
                  ),
                ),
                rating: s.nullable(s.number("Rating shown on the card.")),
                review_count: s.nullable(s.integer("Review count shown on the card.")),
                description: s.nullable(s.string("Additional card text, such as the full listing title.")),
              }),
            ),
          ),
          suggested_followups: s.nullable(
            s.array(
              "Follow-up questions suggested by the target. Uses the same [] and null semantics as citations.",
              s.string("A suggested follow-up question."),
            ),
          ),
        }),
      ),
      video: s.nullable(
        s.looseRequiredObject(
          "Screen recording; available only for done tasks and retained for 30 days. Always null for targets where recording is false.",
          {
            url: s.string(
              "Signed download URL for the MP4 screen recording. Expires at expires_at; fetch the query again for a fresh URL.",
            ),
            poster_url: s.nullable(s.string("540 px wide JPEG of the recording's first frame.")),
            expires_at: s.integer(
              "Expiration timestamp for both URLs, roughly 1 hour after the read. Unix timestamp in milliseconds.",
            ),
            size_bytes: s.nullable(s.integer("Video file size in bytes.")),
          },
        ),
      ),
      created_at: s.integer("Task creation timestamp. Unix timestamp in milliseconds."),
      updated_at: s.integer("Last update timestamp. Unix timestamp in milliseconds."),
      started_at: s.nullable(s.integer("When execution started. Unix timestamp in milliseconds.")),
      finished_at: s.nullable(
        s.integer(
          "When the task reached its final status (done, failed, or unavailable); null before that. Unix timestamp in milliseconds.",
        ),
      ),
    }),
  ),
});

export const listQueriesOutput: JsonSchema = s.looseRequiredObject("Query history.", {
  queries: s.array(
    "Queries across all your API keys, newest first. Excludes tasks and results.",
    s.looseRequiredObject("One queries entry.", {
      query_id: s.string("Query ID."),
      api_key_id: s.string("ID of the API key that submitted the query."),
      query: s.string("Submitted question."),
      targets: s.array("Target IDs.", s.string("A target ID.")),
      status: s.string(
        "Starts as pending, then transitions permanently to completed (all tasks reached done, failed, or unavailable), timeout (deadline passed first), or failed (could not be queued; see error).",
      ),
      error: s.nullable(s.string("Failure reason when status is failed.")),
      created_at: s.integer("When the query was accepted. Unix timestamp in milliseconds."),
      finished_at: s.nullable(s.integer("When the query left pending. Unix timestamp in milliseconds.")),
      credits_held: s.number("Credits reserved while the query is pending. Resets to 0 once finalized."),
      credits_charged: s.nullable(s.number("Total credits billed. null while pending; only done tasks are charged.")),
    }),
  ),
  next: s.nullable(s.string("Cursor for the next page; pass as the before parameter. null on the last page.")),
});

export const meOutput: JsonSchema = s.looseRequiredObject("User and API key metadata.", {
  user: s.looseRequiredObject("User that owns this API key.", {
    id: s.string("User ID."),
    email: s.string("Account email address."),
    name: s.string("Display name."),
    created_at: s.integer("Account creation timestamp. Unix timestamp in milliseconds."),
  }),
  api_key: s.looseRequiredObject("API key used for this request.", {
    id: s.string("Key ID, matching api_key_id in other endpoints."),
    name: s.string("Name assigned to the key."),
    key_prefix: s.string("Visible prefix for identifying the key."),
    expires_at: s.nullable(
      s.integer("Expiration timestamp, or null if the key never expires. Unix timestamp in milliseconds."),
    ),
    created_at: s.integer("Key creation timestamp. Unix timestamp in milliseconds."),
  }),
});

export const accountOutput: JsonSchema = s.looseRequiredObject("Account status and usage.", {
  user_id: s.string("Your user ID."),
  status: s.string("Account status: active."),
  limits: s.looseRequiredObject("Account limits shared across all API keys, except query_read_rpm (per key).", {
    enqueue_rpm: s.integer("Maximum queries per minute."),
    max_inflight_tasks: s.integer("Maximum concurrent unfinished tasks."),
    daily_task_limit: s.integer("Maximum tasks per UTC day."),
    query_read_rpm: s.integer("Maximum read requests per minute per API key."),
  }),
  usage: s.looseRequiredObject("Current usage against those limits.", {
    queries_last_minute: s.integer("Queries accepted in the last 60 seconds."),
    inflight_tasks: s.integer("Tasks belonging to pending queries."),
    tasks_today: s.integer("Tasks accepted today (UTC)."),
    api_keys: s.integer("Number of API keys on your account."),
  }),
});

export const targetsOutput: JsonSchema = s.looseRequiredObject("Capture targets.", {
  targets: s.array(
    "Targets you can send a query to.",
    s.looseRequiredObject("One targets entry.", {
      id: s.string("Value to pass in the targets field when submitting a query, in the form <platform>-<surface>."),
      platform: s.string("AI platform of the target, such as doubao."),
      surface: s.string(
        "Platform surface where the question is asked. Either app (the Android app) or web (the web version).",
      ),
      recording: s.boolean("Whether tasks on this target include a screen recording."),
      price: s.number("Credits charged per done task on this target."),
    }),
  ),
});

export const creditsOutput: JsonSchema = s.looseRequiredObject("Credit balance.", {
  user_id: s.string("Your user ID."),
  balance: s.number("Total credit balance, including held credits."),
  held: s.number("Credits reserved for pending queries."),
  available: s.number("Spendable credits for new queries (balance minus held)."),
  task_price: s.number("Default credit cost per done task. See GET /v1/targets for each target's price."),
});

export const creditTransactionsOutput: JsonSchema = s.looseRequiredObject("Credit transactions.", {
  transactions: s.array(
    "Balance ledger entries, newest first.",
    s.looseRequiredObject("One transactions entry.", {
      id: s.string("Transaction ID."),
      kind: s.string("Entry type: topup (credit purchase), charge (query billing), or adjust (support adjustment)."),
      amount: s.number("Signed credit delta."),
      balance_after: s.number("Balance after this transaction."),
      ref_id: s.nullable(s.string("query_id for charge, top-up ID for topup, or null for adjust.")),
      note: s.string("Note on an adjustment; empty otherwise."),
      created_at: s.integer("Transaction timestamp. Unix timestamp in milliseconds."),
    }),
  ),
  next: s.nullable(s.string("Cursor for the next page; pass as the before parameter. null on the last page.")),
});
