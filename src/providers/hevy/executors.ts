import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import {
  looseArray,
  optionalInteger,
  optionalRawString,
  optionalRecord,
  optionalScalarString,
  optionalString,
} from "../../core/cast.ts";
import { encodePathSegment, queryParams } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  parseProviderJsonBodyText,
  ProviderRequestError,
  providerResponseError,
  providerUserAgent,
  readProviderTextBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
} from "../provider-runtime.ts";

const baseUrl = "https://api.hevyapp.com";
const planLimitErrors = new Set(["routine-limit-exceeded", "exceeds-custom-exercise-limit"]);
// Hevy returns no events when since is omitted, although its spec documents this default.
const allEventsSince = "1970-01-01T00:00:00Z";

type HevyActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

interface HevyRequest {
  method?: "GET" | "POST" | "PUT";
  path: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
}

type HevyRequestPhase = "validate" | "execute";

async function requestHevy(
  context: ApiKeyProviderContext,
  request: HevyRequest,
  phase: HevyRequestPhase = "execute",
): Promise<unknown> {
  const url = new URL(request.path, baseUrl);
  for (const [key, value] of Object.entries(queryParams(request.query ?? {}))) url.searchParams.set(key, value);
  return runProviderRequest({ signal: context.signal, label: "Hevy" }, async (signal) => {
    const headers = new Headers({
      "accept": "application/json",
      "api-key": context.apiKey,
      "user-agent": providerUserAgent,
    });
    if (request.body !== undefined) headers.set("content-type", "application/json");
    const response = await context.fetcher(url, {
      method: request.method ?? "GET",
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal,
    });
    const text = await readProviderTextBody(response, "hevy response", undefined, signal);
    const payload = parseProviderJsonBodyText(text, {
      emptyBody: undefined,
      invalidJsonMessage: "Hevy returned invalid JSON",
      // Errors and the created exercise template ID arrive as plain text.
      invalidJsonFallback: (raw) => raw,
    });
    if (response.ok) return payload;
    const error = optionalRecord(payload);
    const message =
      optionalRawString(error?.message) ??
      optionalRawString(error?.error) ??
      optionalRawString(payload) ??
      `Hevy request failed (${response.status})`;
    // A key rejected while connecting is a form error, not a reconnect prompt.
    const rejectedKey = response.status === 401 || response.status === 403;
    // Hevy also answers 403 when a free account hits its routine or custom exercise limit; the key is fine.
    const planLimit = planLimitErrors.has(optionalRawString(error?.error) ?? "");
    const status = (phase === "validate" && rejectedKey) || planLimit ? 400 : response.status;
    throw new ProviderRequestError(status, `Hevy: ${message}`);
  });
}

function pagination(input: Record<string, unknown>): Record<string, QueryValue> {
  return { page: optionalInteger(input.page), pageSize: optionalInteger(input.pageSize) };
}

/** Creating or updating a workout returns it wrapped in a single-element array. */
function savedWorkout(payload: unknown): Record<string, unknown> {
  const [workout] = looseArray(requiredResponseRecord(payload, "Hevy saved workout").workout);
  return requiredResponseRecord(workout, "Hevy saved workout");
}

const handlers: ProviderActionHandlers<"hevy", HevyActionHandler> = {
  async get_user_info(_input, context) {
    const payload = requiredResponseRecord(await requestHevy(context, { path: "/v1/user/info" }), "Hevy user info");
    return { user: requiredResponseRecord(payload.data, "Hevy user info data") };
  },
  list_workouts(input, context) {
    return requestHevy(context, { path: "/v1/workouts", query: pagination(input) });
  },
  get_workout_count(_input, context) {
    return requestHevy(context, { path: "/v1/workouts/count" });
  },
  list_workout_events(input, context) {
    return requestHevy(context, {
      path: "/v1/workouts/events",
      query: { ...pagination(input), since: optionalString(input.since) ?? allEventsSince },
    });
  },
  async get_workout(input, context) {
    return { workout: await requestHevy(context, { path: `/v1/workouts/${encodePathSegment(input.workoutId)}` }) };
  },
  async create_workout(input, context) {
    const payload = await requestHevy(context, {
      method: "POST",
      path: "/v1/workouts",
      body: { workout: input.workout },
    });
    return { workout: savedWorkout(payload) };
  },
  async update_workout(input, context) {
    const payload = await requestHevy(context, {
      method: "PUT",
      path: `/v1/workouts/${encodePathSegment(input.workoutId)}`,
      body: { workout: input.workout },
    });
    return { workout: savedWorkout(payload) };
  },
  list_routines(input, context) {
    return requestHevy(context, { path: "/v1/routines", query: pagination(input) });
  },
  get_routine(input, context) {
    return requestHevy(context, { path: `/v1/routines/${encodePathSegment(input.routineId)}` });
  },
  create_routine(input, context) {
    return requestHevy(context, { method: "POST", path: "/v1/routines", body: { routine: input.routine } });
  },
  update_routine(input, context) {
    return requestHevy(context, {
      method: "PUT",
      path: `/v1/routines/${encodePathSegment(input.routineId)}`,
      body: { routine: input.routine },
    });
  },
  list_exercise_templates(input, context) {
    return requestHevy(context, { path: "/v1/exercise_templates", query: pagination(input) });
  },
  async get_exercise_template(input, context) {
    const exerciseTemplate = await requestHevy(context, {
      path: `/v1/exercise_templates/${encodePathSegment(input.exerciseTemplateId)}`,
    });
    return { exercise_template: exerciseTemplate };
  },
  async create_exercise_template(input, context) {
    const payload = await requestHevy(context, {
      method: "POST",
      path: "/v1/exercise_templates",
      body: { exercise: input.exercise },
    });
    // The API answers with the bare ID as text, although its spec documents {"id": ...}.
    const id = optionalScalarString(optionalRecord(payload)?.id ?? payload);
    if (!id) throw providerResponseError("Hevy created exercise template has no id");
    return { id };
  },
  get_exercise_history(input, context) {
    return requestHevy(context, {
      path: `/v1/exercise_history/${encodePathSegment(input.exerciseTemplateId)}`,
      query: { start_date: optionalString(input.startDate), end_date: optionalString(input.endDate) },
    });
  },
  list_routine_folders(input, context) {
    return requestHevy(context, { path: "/v1/routine_folders", query: pagination(input) });
  },
  async get_routine_folder(input, context) {
    const folder = await requestHevy(context, { path: `/v1/routine_folders/${encodePathSegment(input.folderId)}` });
    return { routine_folder: folder };
  },
  async create_routine_folder(input, context) {
    const payload = await requestHevy(context, {
      method: "POST",
      path: "/v1/routine_folders",
      body: { routine_folder: { title: input.title } },
    });
    return { routine_folder: requiredResponseRecord(payload, "Hevy created routine folder").routine_folder };
  },
  list_body_measurements(input, context) {
    return requestHevy(context, { path: "/v1/body_measurements", query: pagination(input) });
  },
  async get_body_measurement(input, context) {
    const measurement = await requestHevy(context, {
      path: `/v1/body_measurements/${encodePathSegment(input.date)}`,
    });
    return { body_measurement: measurement };
  },
  async create_body_measurement(input, context) {
    await requestHevy(context, { method: "POST", path: "/v1/body_measurements", body: input });
    return { date: input.date };
  },
  async update_body_measurement(input, context) {
    const { date, ...measurements } = input;
    await requestHevy(context, {
      method: "PUT",
      path: `/v1/body_measurements/${encodePathSegment(date)}`,
      body: measurements,
    });
    return { date };
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors("hevy", handlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = requiredResponseRecord(
      await requestHevy(
        { apiKey: requiredInputString(input.apiKey, "API Key"), fetcher, signal },
        { path: "/v1/user/info" },
        "validate",
      ),
      "Hevy user info",
    );
    const user = requiredResponseRecord(payload.data, "Hevy user info data");
    return {
      profile: {
        accountId: optionalRawString(user.id),
        displayName: optionalRawString(user.name) ?? optionalRawString(user.username) ?? "Hevy Account",
      },
      grantedScopes: [],
      metadata: { validationEndpoint: "/v1/user/info" },
    };
  },
};

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "hevy",
  baseUrl,
  auth: { type: "api_key_header", name: "api-key" },
  skipDnsValidation: true,
});
