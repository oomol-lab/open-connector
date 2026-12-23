import type { CredentialValidationResult } from "../../core/types.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";

import {
  optionalBoolean,
  optionalInteger,
  optionalNumber,
  optionalNumberLike,
  optionalRecord,
  optionalString,
} from "../../core/cast.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderErrorTextBody,
  readProviderJsonBody,
  requiredInputString,
  runProviderRequest,
} from "../provider-runtime.ts";

export const vobizApiBaseUrl: string = "https://api.vobiz.ai/api/v1";

interface VobizActionContext {
  authId: string;
  authToken: string;
  fetcher: ProviderFetch;
  signal?: AbortSignal;
}

interface VobizRequestInput extends VobizActionContext {
  method?: string;
  path: string;
  query?: Array<[string, string | number | undefined]>;
  body?: Record<string, unknown>;
  phase: "validate" | "execute";
}

type VobizPayload = Record<string, unknown>;

type VobizActionHandler = (input: Record<string, unknown>, context: VobizActionContext) => Promise<unknown>;

export async function validateVobizCredential(
  values: Record<string, string>,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const authId = requiredInputString(values.authId, "authId");
  const authToken = requiredInputString(values.authToken, "authToken");
  const account = await vobizRequest<VobizPayload>({
    authId,
    authToken,
    path: "/auth/me",
    fetcher,
    signal,
    phase: "validate",
  });
  const accountId = optionalString(account.auth_id);
  if (!accountId) throw providerResponseError("Vobiz account response is missing auth_id");
  return {
    profile: {
      accountId,
      displayName: optionalString(account.name) ?? optionalString(account.company) ?? accountId,
    },
    metadata: { authId: accountId },
  };
}

function accountPath(context: VobizActionContext, suffix: string): string {
  return `/Account/${encodeNonDotPathSegment(context.authId)}${suffix}`;
}

async function vobizGetAccount(_input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const account = await vobizRequest<VobizPayload>({ ...context, path: "/auth/me", phase: "execute" });
  return {
    authId: optionalString(account.auth_id) ?? context.authId,
    name: optionalString(account.name) ?? null,
    email: optionalString(account.email) ?? null,
    company: optionalString(account.company) ?? null,
    accountType: optionalString(account.account_type) ?? null,
    postpaid: optionalBoolean(account.postpaid) ?? null,
    enabled: optionalBoolean(account.enabled) ?? null,
    country: optionalString(account.country) ?? null,
    timezone: optionalString(account.timezone) ?? null,
    cpsLimit: optionalInteger(account.cps_limit) ?? null,
    concurrentCallsLimit: optionalInteger(account.concurrent_calls_limit) ?? null,
  };
}

async function vobizGetBalance(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const currency = (optionalString(input.currency) ?? "INR").toUpperCase();
  const payload = await vobizRequest<VobizPayload>({
    ...context,
    path: accountPath(context, `/balance/${encodeNonDotPathSegment(currency)}`),
    phase: "execute",
  });
  return {
    currency: optionalString(payload.currency) ?? currency,
    balance: optionalNumberLike(payload.balance) ?? null,
    availableBalance: optionalNumberLike(payload.available_balance) ?? null,
    reservedFunds: optionalNumberLike(payload.reserved_funds) ?? null,
    promotionalBalance: optionalNumberLike(payload.promotional_balance) ?? null,
    creditLimit: optionalNumberLike(payload.credit_limit) ?? null,
    isPostpaid: optionalBoolean(payload.is_postpaid) ?? null,
    status: optionalString(payload.status) ?? null,
  };
}

async function vobizListPhoneNumbers(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const payload = await vobizRequest<{ items?: VobizPayload[]; page?: unknown; per_page?: unknown; total?: unknown }>({
    ...context,
    path: accountPath(context, "/numbers"),
    query: [
      ["search", optionalString(input.search)],
      ["page", optionalInteger(input.page)],
      ["per_page", optionalInteger(input.perPage)],
    ],
    phase: "execute",
  });
  return {
    phoneNumbers: (payload.items ?? []).map((item) => normalizeVobizPhoneNumber(item)),
    page: optionalInteger(payload.page) ?? null,
    perPage: optionalInteger(payload.per_page) ?? null,
    total: optionalInteger(payload.total) ?? null,
  };
}

async function vobizListCalls(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const startDate = optionalString(input.startDate);
  const endDate = optionalString(input.endDate);
  if ((startDate === undefined) !== (endDate === undefined)) {
    throw new ProviderRequestError(400, "startDate and endDate must be sent together");
  }
  const payload = await vobizRequest<{ data?: VobizPayload[]; pagination?: VobizPayload }>({
    ...context,
    path: accountPath(context, "/cdr"),
    query: [
      ["from_number", optionalString(input.fromNumber)],
      ["to_number", optionalString(input.toNumber)],
      ["start_date", startDate],
      ["end_date", endDate],
      ["call_direction", optionalString(input.direction)],
      ["min_duration", optionalInteger(input.minDuration)],
      ["hangup_cause", optionalString(input.hangupCause)],
      ["page", optionalInteger(input.page)],
      ["per_page", optionalInteger(input.perPage)],
    ],
    phase: "execute",
  });
  const pagination = payload.pagination ?? {};
  return {
    calls: (payload.data ?? []).map((record) => normalizeVobizCallRecord(record)),
    page: optionalInteger(pagination.page) ?? null,
    perPage: optionalInteger(pagination.per_page) ?? null,
    total: optionalInteger(pagination.total) ?? null,
    pages: optionalInteger(pagination.pages) ?? null,
    hasNext: optionalBoolean(pagination.has_next) ?? null,
  };
}

async function vobizGetCall(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const callUuid = requiredInputString(input.callUuid, "callUuid");
  const payload = await vobizRequest<{ data?: VobizPayload }>({
    ...context,
    path: accountPath(context, `/cdr/${encodeNonDotPathSegment(callUuid)}`),
    phase: "execute",
  });
  return normalizeVobizCallRecord(optionalRecord(payload.data) ?? {});
}

async function vobizCreateCall(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const body: Record<string, unknown> = {
    from: requiredInputString(input.from, "from"),
    to: requiredInputString(input.to, "to"),
    answer_url: requiredInputString(input.answerUrl, "answerUrl"),
    answer_method: optionalString(input.answerMethod) ?? "POST",
  };
  const optionalFields: Array<[string, unknown]> = [
    ["hangup_url", optionalString(input.hangupUrl)],
    ["hangup_method", optionalString(input.hangupMethod)],
    ["ring_url", optionalString(input.ringUrl)],
    ["fallback_url", optionalString(input.fallbackUrl)],
    ["caller_name", optionalString(input.callerName)],
    ["ring_timeout", optionalInteger(input.ringTimeout)],
    ["time_limit", optionalInteger(input.timeLimit)],
    ["machine_detection", optionalString(input.machineDetection)],
  ];
  for (const [key, value] of optionalFields) {
    if (value !== undefined) body[key] = value;
  }
  const payload = await vobizRequest<VobizPayload>({
    ...context,
    method: "POST",
    path: accountPath(context, "/Call/"),
    body,
    phase: "execute",
  });
  const requestUuid = optionalString(payload.request_uuid);
  if (!requestUuid) throw providerResponseError("Vobiz create call response is missing request_uuid");
  return {
    requestUuid,
    apiId: optionalString(payload.api_id) ?? null,
    message: optionalString(payload.message) ?? null,
  };
}

async function vobizHangupCall(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const callUuid = requiredInputString(input.callUuid, "callUuid");
  await vobizRequest<unknown>({
    ...context,
    method: "DELETE",
    path: accountPath(context, `/Call/${encodeNonDotPathSegment(callUuid)}/`),
    phase: "execute",
  });
  return { callUuid, hungUp: true };
}

async function vobizListRecordings(input: Record<string, unknown>, context: VobizActionContext): Promise<unknown> {
  const payload = await vobizRequest<{ objects?: VobizPayload[]; meta?: VobizPayload }>({
    ...context,
    path: accountPath(context, "/Recording/"),
    query: [
      ["limit", optionalInteger(input.limit)],
      ["offset", optionalInteger(input.offset)],
    ],
    phase: "execute",
  });
  const meta = payload.meta ?? {};
  return {
    recordings: (payload.objects ?? []).map((recording) => normalizeVobizRecording(recording)),
    limit: optionalInteger(meta.limit) ?? null,
    offset: optionalInteger(meta.offset) ?? null,
    totalCount: optionalInteger(meta.total_count) ?? null,
    hasNext: optionalString(meta.next) !== undefined,
  };
}

async function vobizRequest<T>(input: VobizRequestInput): Promise<T> {
  const url = new URL(`${vobizApiBaseUrl}${input.path}`);
  for (const [key, value] of input.query ?? []) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const headers = new Headers({
    "x-auth-id": input.authId,
    "x-auth-token": input.authToken,
    "accept": "application/json",
    "user-agent": providerUserAgent,
  });
  if (input.body) headers.set("content-type", "application/json");

  return runProviderRequest({ signal: input.signal, label: "Vobiz" }, async (signal) => {
    const response = await input.fetcher(url.toString(), {
      method: input.method ?? (input.body ? "POST" : "GET"),
      headers,
      body: input.body ? JSON.stringify(input.body) : undefined,
      signal,
    });

    if (response.ok) {
      const payload = optionalRecord(
        await readProviderJsonBody(response, {
          emptyBody: input.method === "DELETE" ? {} : undefined,
          invalidJsonMessage: "Vobiz returned an invalid JSON response",
          invalidJsonStatus: 502,
        }),
      );
      if (!payload) throw providerResponseError("Vobiz returned an empty or non-object response");
      return payload as T;
    }

    const message = await readVobizError(response, signal);
    if (response.status === 429) throw new ProviderRequestError(429, message);
    if (input.phase === "validate" && (response.status === 401 || response.status === 403)) {
      throw new ProviderRequestError(400, message);
    }
    throw new ProviderRequestError(response.status || 502, message);
  });
}

function normalizeVobizPhoneNumber(payload: VobizPayload): Record<string, unknown> {
  return {
    e164: optionalString(payload.e164) ?? "",
    country: optionalString(payload.country) ?? null,
    region: optionalString(payload.region) ?? null,
    status: optionalString(payload.status) ?? null,
    voiceEnabled: optionalBoolean(payload.voice_enabled) ?? null,
    applicationId: optionalString(payload.application_id) ?? null,
    monthlyFee: optionalNumberLike(payload.monthly_fee) ?? null,
    currency: optionalString(payload.currency) ?? null,
    purchasedAt: optionalString(payload.purchased_at) ?? null,
  };
}

function normalizeVobizCallRecord(payload: VobizPayload): Record<string, unknown> {
  const callUuid = optionalString(payload.uuid) ?? optionalString(payload.call_uuid);
  if (!callUuid) throw providerResponseError("Vobiz call record is missing its UUID");
  return {
    callUuid,
    direction: optionalString(payload.call_direction) ?? null,
    from: optionalString(payload.caller_id_number) ?? null,
    to: optionalString(payload.destination_number) ?? null,
    callerName: optionalString(payload.caller_id_name) ?? null,
    hangupCause: optionalString(payload.hangup_cause) ?? null,
    hangupCauseName: optionalString(payload.hangup_cause_name) ?? null,
    hangupSource: optionalString(payload.hangup_source) ?? null,
    duration: wholeSeconds(payload.duration),
    billSeconds: wholeSeconds(payload.billsec),
    ringTime: wholeSeconds(payload.ring_time),
    cost: optionalNumber(payload.total_cost) ?? optionalNumberLike(payload.cost) ?? null,
    currency: optionalString(payload.currency) ?? null,
    startTime: optionalString(payload.start_time) ?? null,
    answerTime: optionalString(payload.answer_time) ?? null,
    endTime: optionalString(payload.end_time) ?? null,
    failureReason: optionalString(payload.failure_reason) ?? null,
    sipCallId: optionalString(payload.sip_call_id) ?? null,
    context: optionalString(payload.context) ?? null,
  };
}

function normalizeVobizRecording(payload: VobizPayload): Record<string, unknown> {
  return {
    recordingId: optionalString(payload.recording_id) ?? "",
    callUuid: optionalString(payload.call_uuid) ?? null,
    conferenceName: optionalString(payload.conference_name) ?? null,
    from: optionalString(payload.from_number) ?? null,
    to: optionalString(payload.to_number) ?? null,
    recordingUrl: optionalString(payload.recording_url) ?? null,
    recordingFormat: optionalString(payload.recording_format) ?? null,
    durationMs: optionalNumberLike(payload.recording_duration_ms) ?? null,
    addTime: optionalString(payload.add_time) ?? null,
  };
}

async function readVobizError(response: Response, signal: AbortSignal): Promise<string> {
  const fallback = `Vobiz request failed with ${response.status}`;
  const rawText = (await readProviderErrorTextBody(response, "Vobiz error response", signal)).trim();
  if (!rawText) {
    return fallback;
  }
  try {
    const payload = optionalRecord(JSON.parse(rawText));
    if (!payload) {
      return fallback;
    }
    // Vobiz uses both {"message": "..."} and {"error": {"code": 401, "message": "..."}}.
    const nested = optionalRecord(payload.error);
    return (
      optionalString(payload.message) ??
      optionalString(nested?.message) ??
      optionalString(payload.error) ??
      optionalString(payload.detail) ??
      fallback
    );
  } catch {
    return rawText;
  }
}

export const vobizActionHandlers: ProviderActionHandlers<"vobiz", VobizActionHandler> = {
  get_account: vobizGetAccount,
  get_balance: vobizGetBalance,
  list_phone_numbers: vobizListPhoneNumbers,
  list_calls: vobizListCalls,
  get_call: vobizGetCall,
  create_call: vobizCreateCall,
  hangup_call: vobizHangupCall,
  list_recordings: vobizListRecordings,
};

// Durations arrive as numbers or numeric strings; report whole seconds.
function wholeSeconds(value: unknown): number | null {
  const parsed = optionalNumberLike(value);
  return parsed === undefined ? null : Math.round(parsed);
}
