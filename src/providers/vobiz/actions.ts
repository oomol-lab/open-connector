import type { ActionDefinition } from "../../core/types.ts";

import { s } from "../../core/json-schema.ts";
import { defineProviderAction } from "../../core/provider-definition.ts";

const service = "vobiz";

const accountSchema = s.actionOutput(
  {
    authId: s.string("The Vobiz account Auth ID."),
    name: s.nullableString("The account holder name."),
    email: s.nullableString("The account email address."),
    company: s.nullableString("The company name on the account."),
    accountType: s.nullableString("The Vobiz account type."),
    postpaid: s.nullableBoolean("Whether the account is billed postpaid."),
    enabled: s.nullableBoolean("Whether the account is enabled."),
    country: s.nullableString("The account country code."),
    timezone: s.nullableString("The account timezone."),
    cpsLimit: s.nullableInteger("The maximum number of calls the account may start per second."),
    concurrentCallsLimit: s.nullableInteger("The maximum number of simultaneous calls on the account."),
  },
  "The normalized Vobiz account profile. Credentials are never returned.",
);
const balanceSchema = s.actionOutput(
  {
    currency: s.string("The currency of the balance."),
    balance: s.nullableNumber("The account balance."),
    availableBalance: s.nullableNumber("The balance available for new calls after reserved funds."),
    reservedFunds: s.nullableNumber("Funds held for calls in progress."),
    promotionalBalance: s.nullableNumber("Promotional credit on the account."),
    creditLimit: s.nullableNumber("The credit limit for postpaid accounts."),
    isPostpaid: s.nullableBoolean("Whether the account is billed postpaid."),
    status: s.nullableString("The status of the balance wallet."),
  },
  "The normalized Vobiz account balance.",
);
const phoneNumberSchema = s.object("One phone number rented by the Vobiz account.", {
  e164: s.string("The phone number in E.164 format."),
  country: s.nullableString("The ISO country code of the number."),
  region: s.nullableString("The region or city of the number."),
  status: s.nullableString("The status of the number."),
  voiceEnabled: s.nullableBoolean("Whether the number can make and receive voice calls."),
  applicationId: s.nullableString("The Vobiz application that answers calls to this number, if any."),
  monthlyFee: s.nullableNumber("The monthly rental fee of the number."),
  currency: s.nullableString("The currency of the rental fee."),
  purchasedAt: s.nullableString("When the number was rented."),
});
const callRecordSchema = s.object("One normalized Vobiz call detail record.", {
  callUuid: s.string("The Vobiz call UUID."),
  direction: s.nullableString("The call direction, inbound or outbound."),
  from: s.nullableString("The caller phone number."),
  to: s.nullableString("The called phone number."),
  callerName: s.nullableString("The caller name, when one was sent."),
  hangupCause: s.nullableString("The telephony hangup cause, such as NORMAL_CLEARING or NO_ANSWER."),
  hangupCauseName: s.nullableString("A readable name for the hangup cause."),
  hangupSource: s.nullableString("Which side ended the call."),
  duration: s.nullableInteger("The total call duration in seconds."),
  billSeconds: s.nullableInteger("The billed duration in seconds."),
  ringTime: s.nullableInteger("How long the call rang, in seconds."),
  cost: s.nullableNumber("The total cost of the call."),
  currency: s.nullableString("The currency of the call cost."),
  startTime: s.nullableString("When the call started."),
  answerTime: s.nullableString("When the call was answered, if it was."),
  endTime: s.nullableString("When the call ended."),
  failureReason: s.nullableString("Why the call failed, if it did."),
  sipCallId: s.nullableString("The SIP Call-ID of the call."),
  context: s.nullableString("The product the call went through, such as voice-api or sip-trunking."),
});
const recordingSchema = s.object("One normalized Vobiz call recording.", {
  recordingId: s.string("The Vobiz recording ID."),
  callUuid: s.nullableString("The UUID of the recorded call."),
  conferenceName: s.nullableString("The conference that was recorded, if any."),
  from: s.nullableString("The caller phone number."),
  to: s.nullableString("The called phone number."),
  recordingUrl: s.nullableString("The URL of the recording file."),
  recordingFormat: s.nullableString("The audio format of the recording."),
  durationMs: s.nullableNumber("The recording length in milliseconds."),
  addTime: s.nullableString("When the recording was created."),
});
const pageSchema = s.positiveInteger("The page number to return, starting at 1.");
const listCallsInputSchema = s.actionInput(
  {
    fromNumber: s.string("Only include calls from this phone number."),
    toNumber: s.string("Only include calls to this phone number."),
    startDate: s.date("Only include calls on or after this date (YYYY-MM-DD). Send together with endDate."),
    endDate: s.date("Only include calls on or before this date (YYYY-MM-DD). Send together with startDate."),
    direction: s.stringEnum("Only include calls in this direction.", ["inbound", "outbound"]),
    minDuration: s.nonNegativeInteger("Only include calls lasting at least this many seconds."),
    hangupCause: s.string("Only include calls with this hangup cause, such as NORMAL_CLEARING."),
    page: pageSchema,
    perPage: s.integer("The maximum number of calls to return in one page.", { minimum: 1, maximum: 100 }),
  },
  [],
  "The input payload for listing Vobiz calls.",
);
listCallsInputSchema.dependentRequired = { startDate: ["endDate"], endDate: ["startDate"] };
const httpMethodSchema = s.stringEnum("The HTTP method Vobiz should use for the URL.", ["GET", "POST"]);

export const vobizActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_account",
    operationType: "read",
    description: "Fetch the profile and call limits of the connected Vobiz account.",
    requiredScopes: [],
    inputSchema: s.actionInput({}, [], "No input is required for this action."),
    outputSchema: accountSchema,
  }),
  defineProviderAction(service, {
    name: "get_balance",
    operationType: "read",
    description: "Fetch the current balance of the connected Vobiz account in one currency.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      { currency: s.withDefault(s.nonEmptyString("The ISO currency code of the balance, such as INR or USD."), "INR") },
      [],
      "The input payload for fetching a Vobiz balance.",
    ),
    outputSchema: balanceSchema,
  }),
  defineProviderAction(service, {
    name: "list_phone_numbers",
    operationType: "read",
    description: "List the phone numbers rented by the connected Vobiz account.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        search: s.string("Only include numbers matching this phone number, including the country code."),
        page: pageSchema,
        perPage: s.positiveInteger("The maximum number of phone numbers to return in one page."),
      },
      [],
      "The input payload for listing Vobiz phone numbers.",
    ),
    outputSchema: s.actionOutput(
      {
        phoneNumbers: s.array("The phone numbers on the account.", phoneNumberSchema),
        page: s.nullableInteger("The current page number."),
        perPage: s.nullableInteger("The page size for this result."),
        total: s.nullableInteger("The total number of phone numbers on the account."),
      },
      "The output payload for listing Vobiz phone numbers.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_calls",
    operationType: "read",
    description:
      "List completed Vobiz calls (call detail records) with optional number, date, direction, and pagination filters.",
    requiredScopes: [],
    inputSchema: listCallsInputSchema,
    outputSchema: s.actionOutput(
      {
        calls: s.array("The normalized call detail records.", callRecordSchema),
        page: s.nullableInteger("The current page number."),
        perPage: s.nullableInteger("The page size for this result."),
        total: s.nullableInteger("The total number of calls matching the filters."),
        pages: s.nullableInteger("The total number of pages."),
        hasNext: s.nullableBoolean("Whether another page of calls exists."),
      },
      "The output payload for listing Vobiz calls.",
    ),
  }),
  defineProviderAction(service, {
    name: "get_call",
    operationType: "read",
    description: "Fetch the call detail record of one completed Vobiz call.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      { callUuid: s.nonEmptyString("The UUID of the completed call to fetch.") },
      ["callUuid"],
      "The input payload for fetching one Vobiz call.",
    ),
    outputSchema: callRecordSchema,
  }),
  defineProviderAction(service, {
    name: "create_call",
    operationType: "write",
    description:
      "Place an outbound Vobiz call to a phone number or SIP URI. When the call is answered, Vobiz fetches call instructions (VobizXML) from answerUrl.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        to: s.nonEmptyString(
          "The phone number in E.164 format or SIP URI to call. Separate several destinations with < to call them all.",
        ),
        from: s.nonEmptyString("A phone number on the account to use as caller ID."),
        answerUrl: s.url("The URL that returns VobizXML instructions when the call is answered."),
        answerMethod: httpMethodSchema,
        hangupUrl: s.url("The URL Vobiz notifies when the call ends."),
        hangupMethod: httpMethodSchema,
        ringUrl: s.url("The URL Vobiz notifies when the call starts ringing."),
        fallbackUrl: s.url("The URL Vobiz requests when answerUrl fails."),
        callerName: s.string("The caller name to show, up to 50 characters.", { maxLength: 50 }),
        ringTimeout: s.positiveInteger("Seconds to ring before giving up."),
        timeLimit: s.positiveInteger("The maximum call length in seconds after it is answered."),
        machineDetection: s.stringEnum("Detect answering machines: true reports it, hangup ends the call.", [
          "true",
          "hangup",
        ]),
      },
      ["to", "from", "answerUrl"],
      "The input payload for creating a Vobiz call.",
    ),
    outputSchema: s.actionOutput(
      {
        requestUuid: s.string(
          "The request UUID of the queued call. Use it to match the call in answer and hangup callbacks.",
        ),
        apiId: s.nullableString("The Vobiz API request ID."),
        message: s.nullableString("The status message from Vobiz."),
      },
      "The output payload for creating a Vobiz call.",
    ),
  }),
  defineProviderAction(service, {
    name: "hangup_call",
    operationType: "write",
    description: "End a Vobiz call that is in progress.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      { callUuid: s.nonEmptyString("The UUID of the live call to end.") },
      ["callUuid"],
      "The input payload for ending a Vobiz call.",
    ),
    outputSchema: s.actionOutput(
      {
        callUuid: s.string("The UUID of the call that was ended."),
        hungUp: s.boolean("Whether Vobiz accepted the hangup request."),
      },
      "The output payload for ending a Vobiz call.",
    ),
  }),
  defineProviderAction(service, {
    name: "list_recordings",
    operationType: "read",
    description: "List call and conference recordings on the connected Vobiz account, newest first.",
    requiredScopes: [],
    inputSchema: s.actionInput(
      {
        limit: s.positiveInteger("The maximum number of recordings to return."),
        offset: s.nonNegativeInteger("The number of recordings to skip."),
      },
      [],
      "The input payload for listing Vobiz recordings.",
    ),
    outputSchema: s.actionOutput(
      {
        recordings: s.array("The normalized recordings.", recordingSchema),
        limit: s.nullableInteger("The page size for this result."),
        offset: s.nullableInteger("The offset of the first recording in this result."),
        totalCount: s.nullableInteger("The total number of recordings on the account."),
        hasNext: s.boolean("Whether more recordings exist after this page."),
      },
      "The output payload for listing Vobiz recordings.",
    ),
  }),
];
