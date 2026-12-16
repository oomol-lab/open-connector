import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "billionverify";

// Verification statuses BillionVerify assigns, also the filters of the file results endpoint.
const billionverifyResultStatuses = ["valid", "invalid", "catchall", "role", "unknown", "disposable", "risky"];

const checkSmtpSchema = s.optional(
  s.boolean(
    "Whether to run the live SMTP mailbox check. Omit to use the account default (enabled); false limits the check to syntax, DNS and domain signals.",
  ),
);
const forceRefreshSchema = s.optional(
  s.boolean("Skip cached results and run a fresh live verification. A fresh verification always uses a credit."),
);
const includeDomainReputationSchema = s.optional(
  s.boolean("Also return the blacklist reputation of the domain's mail server in domain_reputation."),
);
const statusSchema = s.stringEnum(
  "The verification status. valid and role addresses are deliverable; catchall means the domain accepts every address; invalid, disposable and risky addresses should be removed; unknown means no conclusion was reached and is not billed.",
  billionverifyResultStatuses,
);
const verificationResultSchema = s.looseObject("The verification result for one email address.", {
  email: s.string("The verified email address."),
  status: statusSchema,
  score: s.optional(s.number("Quality score from 0 to 1.", { minimum: 0, maximum: 1 })),
  reason: s.optional(s.string("The detailed reason for the status, such as smtp_deliverable or mailbox_not_found.")),
  is_deliverable: s.optional(s.boolean("Whether the mailbox was confirmed to accept mail.")),
  is_disposable: s.optional(s.boolean("Whether the address belongs to a disposable or temporary email provider.")),
  is_catchall: s.optional(s.boolean("Whether the domain accepts mail for every address.")),
  is_role: s.optional(s.boolean("Whether the address is role-based, such as info@ or support@.")),
  is_free: s.optional(s.boolean("Whether the address is hosted by a free email provider.")),
  domain: s.optional(s.string("The domain of the email address.")),
  mx_records: s.optional(s.nullable(s.array("The domain's MX records.", s.string("An MX host.")))),
  smtp_result: s.optional(
    s.stringEnum("The outcome of the SMTP check alone, independent of the status.", [
      "not_checked",
      "deliverable",
      "undeliverable",
      "inconclusive",
    ]),
  ),
  domain_suggestion: s.optional(s.string("A suggested correction when the domain looks like a typo.")),
  retryable: s.optional(s.boolean("Whether running the check again with force_refresh could give a different result.")),
  credits_used: s.optional(s.nonNegativeInteger("Credits used for this address.")),
  retry_after_seconds: s.optional(
    s.nullable(s.nonNegativeInteger("Seconds to wait before retrying, when the mail server asked for a delay.")),
  ),
  domain_reputation: s.optional(
    s.nullable(
      s.looseObject("The blacklist reputation of the domain's mail server, returned with include_domain_reputation.", {
        checked: s.optional(s.boolean("Whether the reputation check ran.")),
        mx_ip: s.optional(s.nullableString("The IP address of the MX server.")),
        is_listed: s.optional(s.boolean("Whether the IP is on any blacklist.")),
        blacklists: s.optional(s.array("The blacklists that list the IP.", s.string("A blacklist."))),
      }),
    ),
  ),
});
const deliverabilityBucketsSchema = s.optional(
  s.nullable(
    s.looseObject("Counts grouped for list cleaning.", {
      strict_deliverable: s.optional(s.nonNegativeInteger("valid plus role addresses.")),
      usable_with_catchall: s.optional(s.nonNegativeInteger("strict_deliverable plus catch-all addresses.")),
      not_deliverable: s.optional(s.nonNegativeInteger("invalid, disposable and risky addresses to remove.")),
      unknown: s.optional(s.nonNegativeInteger("Addresses without a conclusion.")),
    }),
  ),
);
const jobIdSchema = s.nonEmptyString(
  "The file verification job ID returned as task_id by billionverify.verify_email_file.",
);
const fileLifecycle = {
  startActionId: "billionverify.verify_email_file",
  statusActionId: "billionverify.get_file_verification",
};

export const billionverifyActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "verify_email",
    operationType: "read",
    description:
      "Check whether one email address can receive mail, without sending an email. Uses 1 credit; an unknown result is free.",
    inputSchema: s.actionInput(
      {
        email: s.email("The email address to verify."),
        check_smtp: checkSmtpSchema,
        force_refresh: forceRefreshSchema,
        include_domain_reputation: includeDomainReputationSchema,
      },
      ["email"],
      "The email address to verify.",
    ),
    outputSchema: verificationResultSchema,
  }),
  defineProviderAction(service, {
    name: "verify_emails",
    operationType: "read",
    description:
      "Verify up to 50 email addresses in one request and return a result for each. Uses 1 credit per address; unknown results are free.",
    inputSchema: s.actionInput(
      {
        emails: s.array("The email addresses to verify.", s.email("An email address to verify."), {
          minItems: 1,
          maxItems: 50,
        }),
        check_smtp: checkSmtpSchema,
        force_refresh: forceRefreshSchema,
        include_domain_reputation: includeDomainReputationSchema,
      },
      ["emails"],
      "The email addresses to verify.",
    ),
    outputSchema: s.looseObject("Results and counts for the verified addresses.", {
      results: s.array("One verification result per address.", verificationResultSchema),
      total_emails: s.optional(s.nonNegativeInteger("The number of addresses verified.")),
      valid_emails: s.optional(s.nonNegativeInteger("The number of valid addresses.")),
      invalid_emails: s.optional(s.nonNegativeInteger("The number of invalid addresses.")),
      credits_used: s.optional(s.nonNegativeInteger("Credits used by the request.")),
      deliverability_buckets: deliverabilityBucketsSchema,
      retryable_emails: s.optional(
        s.nullable(
          s.array(
            "Addresses whose result may change on a retry with force_refresh.",
            s.string("An email address to retry."),
          ),
        ),
      ),
      deferred_emails: s.optional(
        s.nullable(
          s.array("Addresses moved to background processing; check them again later.", s.string("A deferred address.")),
        ),
      ),
      retry_after_seconds: s.optional(
        s.nullable(s.nonNegativeInteger("Seconds to wait before retrying retryable or deferred addresses.")),
      ),
    }),
  }),
  defineProviderAction(service, {
    name: "verify_email_file",
    operationType: "write",
    description:
      "Upload a CSV, XLSX or TXT file of email addresses for asynchronous verification. Returns a task_id to follow with billionverify.get_file_verification. Uses 1 credit per unique address; unknown results are free.",
    asyncLifecycle: fileLifecycle,
    followUpActions: ["billionverify.get_file_verification", "billionverify.download_file_results"],
    inputSchema: s.requireExactlyOneProperty(
      s.actionInput(
        {
          file: s.optional(s.transitFile("The file to verify, uploaded to the local transit file API.")),
          file_url: s.optional(s.url("A public URL of the file to verify. Files fetched by URL are limited to 20 MB.")),
          file_name: s.optional(
            s.nonEmptyString(
              "The file name sent with file_url, such as leads.csv. Its extension tells the API the format. Defaults to the last segment of the URL path.",
            ),
          ),
          email_column: s.optional(
            s.nonEmptyString(
              "The name of the column that holds the email addresses. Detected automatically when omitted.",
            ),
          ),
          preserve_original: s.optional(
            s.boolean("Whether the result file keeps the file's original columns. Defaults to true."),
          ),
          check_smtp: checkSmtpSchema,
        },
        [],
        "The file to verify, as a transit file or a public URL.",
      ),
      ["file", "file_url"],
    ),
    outputSchema: s.looseObject("The created file verification job.", {
      task_id: s.string("The job ID to pass to billionverify.get_file_verification."),
      status: s.string("The initial job status, such as pending or preparing."),
      file_name: s.optional(s.string("The name of the uploaded file.")),
      file_size: s.optional(s.nonNegativeInteger("The size of the uploaded file in bytes.")),
      estimated_count: s.optional(s.nonNegativeInteger("The estimated number of addresses in the file.")),
      email_column: s.optional(s.nullableString("The detected email column.")),
    }),
  }),
  defineProviderAction(service, {
    name: "get_file_verification",
    operationType: "read",
    description:
      "Get the status, progress and per-status counts of a file verification job. Can wait up to 90 seconds for the job to finish. Once it has finished, download the results with billionverify.download_file_results.",
    asyncLifecycle: fileLifecycle,
    followUpActions: ["billionverify.download_file_results"],
    inputSchema: s.actionInput(
      {
        job_id: jobIdSchema,
        wait_seconds: s.optional(
          s.integer("Wait up to this many seconds for the job to finish before returning. Omit to return at once.", {
            minimum: 0,
            maximum: 90,
          }),
        ),
      },
      ["job_id"],
      "The file verification job to read.",
    ),
    outputSchema: s.looseObject("The file verification job.", {
      task_id: s.string("The job ID."),
      status: s.string(
        "The job status: preparing, pending, running, processing, merging, paused, completed, completed_with_warning, failed or cancelled.",
      ),
      progress: s.optional(s.integer("Progress from 0 to 100.", { minimum: 0, maximum: 100 })),
      total_emails: s.optional(s.nonNegativeInteger("The number of addresses in the job.")),
      processed_emails: s.optional(s.nonNegativeInteger("The number of addresses verified so far.")),
      valid_emails: s.optional(s.nonNegativeInteger("Valid addresses.")),
      invalid_emails: s.optional(s.nonNegativeInteger("Invalid addresses.")),
      catchall_emails: s.optional(s.nonNegativeInteger("Catch-all addresses.")),
      role_emails: s.optional(s.nonNegativeInteger("Role-based addresses.")),
      unknown_emails: s.optional(s.nonNegativeInteger("Addresses without a conclusion.")),
      disposable_emails: s.optional(s.nonNegativeInteger("Disposable addresses.")),
      risky_emails: s.optional(s.nonNegativeInteger("Risky addresses.")),
      credits_used: s.optional(s.nonNegativeInteger("Credits used by the job.")),
      deliverability_buckets: deliverabilityBucketsSchema,
      error_message: s.optional(s.nullableString("Why the job failed, when it failed.")),
    }),
  }),
  defineProviderAction(service, {
    name: "download_file_results",
    operationType: "read",
    description:
      "Download the result CSV of a finished file verification job as a transit file, keeping only the rows with the chosen statuses.",
    inputSchema: s.actionInput(
      {
        job_id: jobIdSchema,
        statuses: s.array(
          "The statuses to keep. For list cleaning, valid plus catchall (and role when role addresses are wanted).",
          s.stringEnum("A verification status.", billionverifyResultStatuses),
          { minItems: 1, uniqueItems: true },
        ),
      },
      ["job_id", "statuses"],
      "The finished job and the statuses to keep.",
    ),
    outputSchema: s.actionOutput(
      {
        file: s.requiredObject("The result CSV stored in the local transit file API.", {
          fileId: s.nonEmptyString("The transit file ID, usable as a transit file input of later actions."),
          name: s.string("The file name."),
          mimeType: s.string("The file MIME type."),
          sizeBytes: s.nonNegativeInteger("The file size in bytes."),
          downloadUrl: s.string("The transit download URL."),
        }),
      },
      "The downloaded result file.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_credit_balance",
    operationType: "read",
    description: "Get the credit balance of the connected BillionVerify account. Free.",
    inputSchema: s.actionInput({}, [], "No input is required."),
    outputSchema: s.looseObject("The account credit balance.", {
      credits_balance: s.integer("Credits available."),
      credits_consumed: s.optional(s.nonNegativeInteger("Credits used so far.")),
      credits_added: s.optional(s.nonNegativeInteger("Credits added so far.")),
      api_key_name: s.optional(s.string("The name of the API key in use.")),
      last_updated: s.optional(s.string("When the balance last changed.")),
    }),
  }),
];
