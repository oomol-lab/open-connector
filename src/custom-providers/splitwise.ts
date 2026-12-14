import type {
  ActionDefinition,
  CredentialValidationResult,
  CredentialValidators,
  ProviderDefinition,
  ProviderExecutors,
  ProviderProxyExecutor,
} from "../core/types.ts";
import type { CustomProvider } from "../provider.ts";
import type { ApiKeyProviderContext } from "../providers/provider-executors.ts";

import {
  compactObject,
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalRecord,
  optionalScalarString,
  optionalString,
} from "../core/cast.ts";
import { s } from "../core/json-schema.ts";
import { defineProviderAction } from "../core/provider-definition.ts";
import { defineApiKeyProviderExecutors } from "../providers/provider-executors.ts";
import { defineProviderProxy } from "../providers/provider-proxy.ts";
import {
  createProviderFetch,
  encodeNonDotPathSegment,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../providers/provider-runtime.ts";

const service = "splitwise";
const requestLabel = "Splitwise";
export const splitwiseApiBaseUrl = "https://secure.splitwise.com/api/v3.0";

interface SplitwiseRequestInput {
  path: string;
  method?: "GET" | "POST";
  query?: Record<string, string | undefined>;
  body?: Record<string, unknown>;
}

interface SplitwiseExpenseUserInput {
  user_id?: number;
  first_name?: string;
  last_name?: string;
  email?: string;
  paid_share?: string | number;
  owed_share?: string | number;
}

const rawObjectSchema = s.looseObject("A JSON object returned by Splitwise.");
const rawObjectArraySchema = s.array("A list of JSON objects returned by Splitwise.", rawObjectSchema);
const noInputSchema = s.object("This action requires no input parameters.", {});

const expenseIdSchema = s.positiveInteger("The numeric Splitwise expense ID.");
const groupIdSchema = s.nonNegativeInteger(
  "The numeric Splitwise group ID. Use 0 for non-group expenses when creating or filtering.",
);

const costSchema = s.anyOf("Total expense cost as a decimal string (for example `45.50`) or positive number.", [
  s.nonEmptyString("Decimal string cost, for example `45.50`."),
  s.number("Numeric cost value, serialized as a decimal string.", { exclusiveMinimum: 0 }),
]);

const shareAmountSchema = s.anyOf("Share amount as a decimal string (for example `22.75`) or non-negative number.", [
  s.nonEmptyString("Decimal string share amount, for example `22.75`."),
  s.number("Numeric share amount, serialized as a string.", { minimum: 0 }),
]);

const expenseUserShareSchema = s.object(
  "One participant share entry, flattened into Splitwise `users__{index}__{field}` parameters.",
  {
    user_id: s.positiveInteger("Existing Splitwise user ID."),
    first_name: s.nonEmptyString("First name when inviting a participant by email."),
    last_name: s.string("Last name when inviting a participant by email."),
    email: s.email("Participant email address when `user_id` is omitted."),
    paid_share: shareAmountSchema,
    owed_share: shareAmountSchema,
  },
  {
    optional: ["user_id", "first_name", "last_name", "email", "paid_share", "owed_share"],
  },
);

const repeatIntervalSchema = s.stringEnum(["never", "weekly", "fortnightly", "monthly", "yearly"], {
  description: "Recurring expense interval supported by Splitwise.",
});

const getGroupInputSchema = s.requiredObject("Input parameters for fetching a single Splitwise group.", {
  id: s.positiveInteger("The numeric Splitwise group ID."),
});

const getExpensesInputSchema = s.object(
  "Optional filters and pagination parameters for listing Splitwise expenses.",
  {
    group_id: groupIdSchema,
    friend_id: s.positiveInteger("Filter expenses involving this Splitwise friend user ID."),
    dated_after: s.nonEmptyString("Return expenses dated on or after this ISO 8601 timestamp."),
    dated_before: s.nonEmptyString("Return expenses dated on or before this ISO 8601 timestamp."),
    updated_after: s.nonEmptyString(
      "Return expenses updated after this ISO 8601 timestamp (used for incremental sync).",
    ),
    updated_before: s.nonEmptyString("Return expenses updated before this ISO 8601 timestamp."),
    limit: s.positiveInteger("Maximum number of expenses to return."),
    offset: s.nonNegativeInteger("Number of expenses to skip for pagination."),
  },
  {
    optional: [
      "group_id",
      "friend_id",
      "dated_after",
      "dated_before",
      "updated_after",
      "updated_before",
      "limit",
      "offset",
    ],
  },
);

const getExpenseInputSchema = s.requiredObject("Input parameters for fetching a single Splitwise expense.", {
  id: expenseIdSchema,
});

const createExpenseInputSchema = s.object(
  "Input parameters for creating a Splitwise expense.",
  {
    cost: costSchema,
    description: s.nonEmptyString("Short summary of the expense."),
    details: s.string("Optional long-form notes or details for the expense."),
    date: s.nonEmptyString("ISO 8601 date-time string for when the expense occurred."),
    repeat_interval: repeatIntervalSchema,
    currency_code: s.nonEmptyString("Three-letter ISO 4217 currency code (for example `HKD` or `USD`)."),
    category_id: s.nonNegativeInteger("Numeric Splitwise category ID."),
    group_id: groupIdSchema,
    split_equally: s.boolean("Split the expense equally across all members of `group_id`."),
    payment: s.boolean("Set true to record a debt settlement payment instead of a regular expense."),
    users: s.array(
      "Explicit participant shares; automatically flattened to Splitwise `users__{i}__{field}` keys.",
      expenseUserShareSchema,
      { minItems: 1 },
    ),
  },
  {
    required: ["cost", "description"],
    optional: [
      "details",
      "date",
      "repeat_interval",
      "currency_code",
      "category_id",
      "group_id",
      "split_equally",
      "payment",
      "users",
    ],
    additionalProperties: true,
  },
);

const updateExpenseInputSchema = s.object(
  "Input parameters for updating an existing Splitwise expense.",
  {
    id: expenseIdSchema,
    cost: costSchema,
    description: s.nonEmptyString("Updated short summary of the expense."),
    details: s.string("Updated notes or details."),
    date: s.nonEmptyString("Updated ISO 8601 date-time string."),
    repeat_interval: repeatIntervalSchema,
    currency_code: s.nonEmptyString("Updated three-letter ISO 4217 currency code."),
    category_id: s.nonNegativeInteger("Updated numeric Splitwise category ID."),
    group_id: groupIdSchema,
    split_equally: s.boolean("Recompute equal split across group members."),
    payment: s.boolean("Whether this entry is a settlement payment."),
    users: s.array(
      "Replacement participant shares (overwrites all existing shares on the expense when supplied).",
      expenseUserShareSchema,
      { minItems: 1 },
    ),
  },
  {
    required: ["id"],
    optional: [
      "cost",
      "description",
      "details",
      "date",
      "repeat_interval",
      "currency_code",
      "category_id",
      "group_id",
      "split_equally",
      "payment",
      "users",
    ],
    additionalProperties: true,
  },
);

const deleteExpenseInputSchema = s.requiredObject("Input parameters for deleting a Splitwise expense.", {
  id: expenseIdSchema,
});

const userOutputSchema = s.looseRequiredObject("Response envelope containing the authenticated Splitwise user.", {
  user: rawObjectSchema,
});

const groupsOutputSchema = s.looseRequiredObject("Response envelope containing Splitwise groups.", {
  groups: rawObjectArraySchema,
});

const groupOutputSchema = s.looseRequiredObject("Response envelope containing a single Splitwise group.", {
  group: rawObjectSchema,
});

const friendsOutputSchema = s.looseRequiredObject("Response envelope containing Splitwise friends and balances.", {
  friends: rawObjectArraySchema,
});

const expensesOutputSchema = s.looseRequiredObject("Response envelope containing Splitwise expenses.", {
  expenses: rawObjectArraySchema,
});

const expenseOutputSchema = s.looseRequiredObject("Response envelope containing a single Splitwise expense.", {
  expense: rawObjectSchema,
});

const deleteExpenseOutputSchema = s.looseRequiredObject("Response envelope returned when deleting an expense.", {
  success: s.boolean("Whether Splitwise soft-deleted the expense."),
});

const splitwiseActions: ActionDefinition[] = [
  defineProviderAction(service, {
    name: "get_current_user",
    operationType: "read",
    description: "Get the currently authenticated Splitwise user profile, ID, and default currency.",
    inputSchema: noInputSchema,
    outputSchema: userOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_groups",
    operationType: "read",
    description: "List all Splitwise groups the current user belongs to, including members and balances.",
    inputSchema: noInputSchema,
    outputSchema: groupsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_group",
    operationType: "read",
    description: "Get full details for a single Splitwise group by ID, including simplified debts and members.",
    inputSchema: getGroupInputSchema,
    outputSchema: groupOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_friends",
    operationType: "read",
    description: "List the current user's Splitwise friends along with their balances.",
    inputSchema: noInputSchema,
    outputSchema: friendsOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_expenses",
    operationType: "read",
    description:
      "List Splitwise expenses with optional filters (`updated_after`, `dated_after`, `group_id`, `friend_id`, `limit`, `offset`).",
    inputSchema: getExpensesInputSchema,
    outputSchema: expensesOutputSchema,
  }),
  defineProviderAction(service, {
    name: "get_expense",
    operationType: "read",
    description: "Get full details for a single Splitwise expense by ID, including per-user paid and owed shares.",
    inputSchema: getExpenseInputSchema,
    outputSchema: expenseOutputSchema,
  }),
  defineProviderAction(service, {
    name: "create_expense",
    operationType: "write",
    description: "Create a new Splitwise expense with equal group splitting or explicit per-user paid/owed shares.",
    inputSchema: createExpenseInputSchema,
    outputSchema: expensesOutputSchema,
  }),
  defineProviderAction(service, {
    name: "update_expense",
    operationType: "write",
    description: "Update fields or participant shares on an existing Splitwise expense by ID.",
    inputSchema: updateExpenseInputSchema,
    outputSchema: expensesOutputSchema,
  }),
  defineProviderAction(service, {
    name: "delete_expense",
    operationType: "write",
    description: "Soft-delete a Splitwise expense by ID.",
    inputSchema: deleteExpenseInputSchema,
    outputSchema: deleteExpenseOutputSchema,
  }),
];

export const splitwiseDefinition: ProviderDefinition = {
  service,
  displayName: requestLabel,
  description: "Read and manage Splitwise users, groups, friends, and shared expenses via the Splitwise REST v3.0 API.",
  categories: ["Finance", "Productivity"],
  authTypes: ["api_key"],
  auth: [
    {
      type: "api_key",
      label: "API Key",
      placeholder: "Splitwise personal API key",
      description:
        "A Splitwise personal API key sent in the Authorization Bearer header. Generate one under Your Apps on https://secure.splitwise.com/apps.",
    },
  ],
  homepageUrl: "https://www.splitwise.com",
  actions: splitwiseActions,
};

function requirePositiveId(value: unknown, fieldName: string): string {
  const numeric = optionalInteger(value);
  if (numeric !== undefined && numeric >= 1) {
    return String(numeric);
  }
  const str = optionalString(value);
  if (str && /^[1-9]\d*$/u.test(str)) {
    return str;
  }
  throw providerInputError(`${fieldName} must be a positive integer.`);
}

function optionalNonNegativeIntString(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  const numeric = optionalInteger(value);
  if (numeric !== undefined && numeric >= 0) {
    return String(numeric);
  }
  throw providerInputError(`${fieldName} must be a non-negative integer.`);
}

function optionalPositiveIntString(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  const numeric = optionalInteger(value);
  if (numeric !== undefined && numeric >= 1) {
    return String(numeric);
  }
  throw providerInputError(`${fieldName} must be a positive integer.`);
}

function serializeDecimalAmount(value: unknown, fieldName: string, allowZero: boolean): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
      throw providerInputError(`${fieldName} must be a ${allowZero ? "non-negative" : "positive"} number.`);
    }
    return value.toFixed(2);
  }
  const text = requiredInputString(value, fieldName);
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || (allowZero ? parsed < 0 : parsed <= 0)) {
    throw providerInputError(`${fieldName} must be a ${allowZero ? "non-negative" : "positive"} decimal amount.`);
  }
  return text;
}

function buildExpenseMutationBody(
  input: Record<string, unknown>,
  options: { requireCoreFields: boolean },
): Record<string, unknown> {
  const body: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (key === "id" || key === "users" || value === undefined) continue;
    if (key === "cost") {
      body.cost = serializeDecimalAmount(value, "cost", false);
      continue;
    }
    if (key === "description") {
      body.description = requiredInputString(value, "description");
      continue;
    }
    if (key === "group_id" || key === "category_id") {
      const numeric = optionalInteger(value);
      if (numeric === undefined || numeric < 0) {
        throw providerInputError(`${key} must be a non-negative integer.`);
      }
      body[key] = numeric;
      continue;
    }
    if (key === "split_equally" || key === "payment") {
      const flag = optionalBoolean(value);
      if (flag === undefined) {
        throw providerInputError(`${key} must be a boolean.`);
      }
      body[key] = flag;
      continue;
    }
    body[key] = value;
  }

  if (options.requireCoreFields) {
    if (body.cost === undefined) throw providerInputError("cost is required.");
    if (body.description === undefined) throw providerInputError("description is required.");
  }

  if (input.users !== undefined) {
    if (!Array.isArray(input.users) || input.users.length === 0) {
      throw providerInputError("users must be a non-empty array.");
    }
    input.users.forEach((entry, index) => {
      const share = optionalRecord(entry) as SplitwiseExpenseUserInput | undefined;
      if (!share) {
        throw providerInputError(`users[${index}] must be an object.`);
      }
      const prefix = `users__${index}__`;
      if (share.user_id !== undefined) {
        body[`${prefix}user_id`] = Number(requirePositiveId(share.user_id, `users[${index}].user_id`));
      }
      if (share.first_name !== undefined) {
        body[`${prefix}first_name`] = requiredInputString(share.first_name, `users[${index}].first_name`);
      }
      if (share.last_name !== undefined) {
        body[`${prefix}last_name`] = String(share.last_name);
      }
      if (share.email !== undefined) {
        body[`${prefix}email`] = requiredInputString(share.email, `users[${index}].email`);
      }
      if (share.paid_share !== undefined) {
        body[`${prefix}paid_share`] = serializeDecimalAmount(share.paid_share, `users[${index}].paid_share`, true);
      }
      if (share.owed_share !== undefined) {
        body[`${prefix}owed_share`] = serializeDecimalAmount(share.owed_share, `users[${index}].owed_share`, true);
      }
    });
  }

  return body;
}

function extractSplitwiseErrorsMessage(errors: unknown): string | undefined {
  if (typeof errors === "string") {
    return errors.trim() || undefined;
  }
  if (Array.isArray(errors)) {
    const parts = errors
      .map((item) => optionalScalarString(item)?.trim())
      .filter((item): item is string => Boolean(item));
    return parts.length > 0 ? parts.join("; ") : undefined;
  }
  const record = optionalRecord(errors);
  if (!record) return undefined;
  const entries = Object.entries(record);
  if (entries.length === 0) return undefined;
  const parts: string[] = [];
  for (const [field, value] of entries) {
    const detail = extractSplitwiseErrorsMessage(value);
    if (detail) {
      parts.push(field === "base" ? detail : `${field}: ${detail}`);
    }
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

function assertSplitwisePayloadSucceeded(
  payload: unknown,
  options?: { checkSuccessFlag?: boolean },
): Record<string, unknown> {
  const record = requiredResponseRecord(payload, `${requestLabel} response`);
  const errorMessage = optionalString(record.error) ?? extractSplitwiseErrorsMessage(record.errors);
  if (errorMessage) {
    throw new ProviderRequestError(400, `${requestLabel} rejected request: ${errorMessage}`, {
      errors: record.errors ?? record.error,
    });
  }
  if (options?.checkSuccessFlag && record.success === false) {
    throw new ProviderRequestError(400, `${requestLabel} operation did not succeed`, {
      success: false,
      errors: record.errors,
    });
  }
  return record;
}

async function readSplitwiseError(response: Response, signal?: AbortSignal): Promise<ProviderRequestError> {
  const text = await readProviderErrorTextBody(response, `${requestLabel} error response`, signal);
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = optionalRecord(JSON.parse(text));
  } catch {
    parsed = undefined;
  }
  const message =
    optionalString(parsed?.error) ??
    extractSplitwiseErrorsMessage(parsed?.errors) ??
    (text.trim() || `${requestLabel} request failed with HTTP ${response.status}`);
  const details = withRetryAfterSeconds(
    response,
    compactObject({
      status: response.status,
      error: parsed?.error,
      errors: parsed?.errors,
    }),
  );
  return new ProviderRequestError(response.status, message, details);
}

function splitwiseRequest(input: SplitwiseRequestInput, context: ApiKeyProviderContext): Promise<unknown> {
  return runProviderRequest({ signal: context.signal, label: requestLabel }, async (signal) => {
    const url = new URL(`${splitwiseApiBaseUrl}${input.path}`);
    if (input.query) {
      setSearchParams(url, input.query);
    }
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    });
    if (input.body !== undefined) {
      headers.set("content-type", "application/json");
    }
    const response = await context.fetcher(url, {
      method: input.method ?? "GET",
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      signal,
    });
    if (!response.ok) {
      throw await readSplitwiseError(response, signal);
    }
    return readProviderJsonBody(response, {
      emptyBody: {},
      invalidJsonMessage: `${requestLabel} returned malformed JSON`,
    });
  });
}

const splitwiseExecutors: ProviderExecutors = defineApiKeyProviderExecutors(
  service,
  {
    async get_current_user(_input, context) {
      return assertSplitwisePayloadSucceeded(await splitwiseRequest({ path: "/get_current_user" }, context));
    },
    async get_groups(_input, context) {
      return assertSplitwisePayloadSucceeded(await splitwiseRequest({ path: "/get_groups" }, context));
    },
    async get_group(input, context) {
      const id = encodeNonDotPathSegment(requirePositiveId(input.id, "id"));
      return assertSplitwisePayloadSucceeded(await splitwiseRequest({ path: `/get_group/${id}` }, context));
    },
    async get_friends(_input, context) {
      return assertSplitwisePayloadSucceeded(await splitwiseRequest({ path: "/get_friends" }, context));
    },
    async get_expenses(input, context) {
      const query: Record<string, string | undefined> = {
        group_id: optionalNonNegativeIntString(input.group_id, "group_id"),
        friend_id: optionalPositiveIntString(input.friend_id, "friend_id"),
        dated_after: optionalString(input.dated_after),
        dated_before: optionalString(input.dated_before),
        updated_after: optionalString(input.updated_after),
        updated_before: optionalString(input.updated_before),
        limit: optionalPositiveIntString(input.limit, "limit"),
        offset: optionalNonNegativeIntString(input.offset, "offset"),
      };
      return assertSplitwisePayloadSucceeded(await splitwiseRequest({ path: "/get_expenses", query }, context));
    },
    async get_expense(input, context) {
      const id = encodeNonDotPathSegment(requirePositiveId(input.id, "id"));
      return assertSplitwisePayloadSucceeded(await splitwiseRequest({ path: `/get_expense/${id}` }, context));
    },
    async create_expense(input, context) {
      const body = buildExpenseMutationBody(input, { requireCoreFields: true });
      return assertSplitwisePayloadSucceeded(
        await splitwiseRequest({ path: "/create_expense", method: "POST", body }, context),
      );
    },
    async update_expense(input, context) {
      const id = encodeNonDotPathSegment(requirePositiveId(input.id, "id"));
      const body = buildExpenseMutationBody(input, { requireCoreFields: false });
      return assertSplitwisePayloadSucceeded(
        await splitwiseRequest({ path: `/update_expense/${id}`, method: "POST", body }, context),
      );
    },
    async delete_expense(input, context) {
      const id = encodeNonDotPathSegment(requirePositiveId(input.id, "id"));
      return assertSplitwisePayloadSucceeded(
        await splitwiseRequest({ path: `/delete_expense/${id}`, method: "POST" }, context),
        { checkSuccessFlag: true },
      );
    },
  },
  { skipDnsValidation: true },
);

const splitwiseProxy: ProviderProxyExecutor = defineProviderProxy({
  service,
  baseUrl: splitwiseApiBaseUrl,
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
  defaultHeaders: { accept: "application/json" },
  readError: (response) => readSplitwiseError(response),
});

const splitwiseCredentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }): Promise<CredentialValidationResult> {
    const guardedFetcher = createProviderFetch({ fetch: fetcher, skipDnsValidation: true });
    const payload = assertSplitwisePayloadSucceeded(
      await splitwiseRequest({ path: "/get_current_user" }, { apiKey: input.apiKey, fetcher: guardedFetcher, signal }),
    );
    const user = requiredResponseRecord(payload.user, `${requestLabel} current user`);
    const userId = optionalNumber(user.id) ?? optionalString(user.id);
    if (userId === undefined) {
      throw providerResponseError(`${requestLabel} get_current_user response is missing user.id`);
    }
    const nameParts = [optionalString(user.first_name), optionalString(user.last_name)].filter((part): part is string =>
      Boolean(part),
    );
    const displayName = nameParts.join(" ") || optionalString(user.email) || `Splitwise User ${userId}`;
    return {
      profile: compactObject({
        accountId: String(userId),
        displayName,
        email: optionalString(user.email),
      }),
      metadata: compactObject({
        validationEndpoint: "/get_current_user",
        defaultCurrency: optionalString(user.default_currency),
        locale: optionalString(user.locale),
      }),
    };
  },
};

export const splitwise: CustomProvider = {
  definition: splitwiseDefinition,
  load: async () => ({
    executors: splitwiseExecutors,
    proxy: splitwiseProxy,
    credentialValidators: splitwiseCredentialValidators,
  }),
};
