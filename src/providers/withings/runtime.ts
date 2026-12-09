import type { CredentialValidationResult } from "../../core/types.ts";
import type { OAuthProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderFetch } from "../provider-runtime.ts";
import type { WithingsRequestPhase } from "./api.ts";

import {
  compactObject,
  objectArray,
  optionalNumber,
  optionalNumberLike,
  optionalRecord,
  optionalString,
} from "../../core/cast.ts";
import {
  providerInputError,
  providerResponseError,
  requiredResponseString,
  requiredInputString,
} from "../provider-runtime.ts";
import { requestWithingsAction } from "./api.ts";
import { withingsActivityFields } from "./constants.ts";

const service = "withings";

type WithingsActionHandler = ProviderRuntimeHandler<OAuthProviderContext>;

/** Service path of the legacy user profile webservice. It has no `/v2/` prefix. */
const withingsUserPath = "user";
/** Service path of the body-measure webservice. It has no `/v2/` prefix. */
const withingsMeasurePath = "measure";
/** Service path of the activity webservice. */
const withingsActivityPath = "v2/measure";

/**
 * Display name and unit for the `meastype` values a weight tracker reads: body
 * composition, blood pressure, heart rate, and SpO2. The value returned by the
 * API is already scaled by its `unit` exponent into the unit named here, so this
 * table only describes the result. Every other type keeps its numeric type and
 * no unit, so an unlisted type is still reported rather than dropped.
 *
 * Source: Withings API reference, Measure - Getmeas `meastype` table.
 */
const withingsMeasureTypes: Readonly<Record<number, { name: string; unit?: string }>> = {
  1: { name: "Weight", unit: "kg" },
  4: { name: "Height", unit: "m" },
  5: { name: "Fat Free Mass", unit: "kg" },
  6: { name: "Fat Ratio", unit: "%" },
  8: { name: "Fat Mass Weight", unit: "kg" },
  9: { name: "Diastolic Blood Pressure", unit: "mmHg" },
  10: { name: "Systolic Blood Pressure", unit: "mmHg" },
  11: { name: "Heart Pulse", unit: "bpm" },
  54: { name: "SpO2", unit: "%" },
  76: { name: "Muscle Mass", unit: "kg" },
  77: { name: "Hydration", unit: "kg" },
  88: { name: "Bone Mass", unit: "kg" },
  130: { name: "Atrial Fibrillation Result" },
  168: { name: "Extracellular Water", unit: "kg" },
  169: { name: "Intracellular Water", unit: "kg" },
  170: { name: "Visceral Fat" },
};

/** Action handlers keyed by provider-local action name. */
export const withingsActionHandlers: ProviderActionHandlers<typeof service, WithingsActionHandler> = {
  get_measurements(input, context) {
    return getWithingsMeasurements(input, context);
  },
  get_user_info(_input, context) {
    return getWithingsUserInfo({
      accessToken: context.accessToken,
      fetcher: context.fetcher,
      phase: "execute",
      signal: context.signal,
    });
  },
  list_activity(input, context) {
    return listWithingsActivity(input, context);
  },
};

/**
 * Resolve the Withings account behind an access token for the `oauth2`
 * credential validator.
 *
 * The public Withings API has no dedicated current-account endpoint: the legacy
 * `user?action=getinfo` webservice is the only one that identifies the account
 * without partner request signing. It is served under the `user.info` scope,
 * which is why the definition adds that scope to `requiredScopes`.
 */
export async function fetchWithingsAccountProfile(
  accessToken: string,
  fetcher: ProviderFetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  const profile = await getWithingsUserInfo({
    accessToken,
    fetcher,
    phase: "validate",
    signal,
  });
  const displayName =
    [profile.firstName, profile.lastName].filter((part): part is string => !!part).join(" ") ||
    profile.shortName ||
    `Withings user ${profile.userId}`;

  return {
    profile: {
      accountId: profile.userId,
      displayName,
    },
    // `compactObject` drops `undefined` only, so nullable profile fields are
    // converted first; a missing timezone must not be stored as a `null` key.
    metadata: compactObject({
      withingsUserId: profile.userId,
      timezone: profile.timezone ?? undefined,
      gender: profile.gender ?? undefined,
      birthdate: profile.birthdate ?? undefined,
    }),
  };
}

interface WithingsProfileRequest {
  accessToken: string;
  fetcher: ProviderFetch;
  phase: WithingsRequestPhase;
  signal?: AbortSignal;
}

interface WithingsUserProfile {
  userId: string;
  firstName: string | null;
  lastName: string | null;
  shortName: string | null;
  gender: "male" | "female" | null;
  birthdate: string | null;
  timezone: string | null;
  createdAt: string | null;
  firstWeightMeasureDate: string | null;
  firstActivityMeasureDate: string | null;
}

async function getWithingsUserInfo(input: WithingsProfileRequest): Promise<WithingsUserProfile> {
  const body = await requestWithingsAction({
    action: "getinfo",
    path: withingsUserPath,
    accessToken: input.accessToken,
    fetcher: input.fetcher,
    phase: input.phase,
    signal: input.signal,
  });
  const user = optionalRecord(body.user);
  if (!user) {
    throw providerResponseError("Withings user profile response is missing the user object");
  }

  // The identifier is `id` on current responses and `userid` on older ones;
  // either identifies the same account, so both are accepted.
  const userId = optionalNumberLike(user.id) ?? optionalNumberLike(user.userid);
  if (userId === undefined) {
    throw providerResponseError("Withings user profile response is missing the user id");
  }

  const firstMeasure = optionalRecord(user.firstmeasure);
  const genderCode = optionalNumberLike(user.gender);

  return {
    userId: String(userId),
    firstName: optionalString(user.firstname) ?? null,
    lastName: optionalString(user.lastname) ?? null,
    shortName: optionalString(user.shortname) ?? null,
    gender: genderCode === 0 ? "male" : genderCode === 1 ? "female" : null,
    birthdate: unixSecondsToIso(user.birthdate),
    timezone: optionalString(user.timezone) ?? null,
    createdAt: unixSecondsToIso(user.created),
    firstWeightMeasureDate: optionalString(firstMeasure?.weight) ?? null,
    firstActivityMeasureDate: optionalString(firstMeasure?.activity) ?? null,
  };
}

interface WithingsMeasurement {
  measuredAt: string | null;
  timestamp: number | null;
  groupId: number | null;
  /** Withings attribution code for the group the measurement came from. */
  attribution: number | null;
  meastype: number;
  name: string;
  unit: string | null;
  value: number;
}

async function getWithingsMeasurements(
  input: Record<string, unknown>,
  context: OAuthProviderContext,
): Promise<unknown> {
  const meastypes = readMeasureTypes(input);
  const startdate = readUnixSeconds(input.startdate, "startdate");
  const enddate = readUnixSeconds(input.enddate, "enddate");
  const lastupdate = readUnixSeconds(input.lastupdate, "lastupdate");
  if (startdate !== undefined && enddate !== undefined && enddate < startdate) {
    throw providerInputError("enddate must not be earlier than startdate");
  }
  const offset = readOffset(input.offset);
  // Withings documents no default for `category`, and it also returns the user's
  // objectives (2) when the filter is absent, so a weight tracker would see goal
  // weights mixed into the measured ones. Ask for real measurements explicitly.
  const category = readCategory(input.category) ?? 1;

  const body = await requestWithingsAction({
    action: "getmeas",
    path: withingsMeasurePath,
    accessToken: context.accessToken,
    fetcher: context.fetcher,
    phase: "execute",
    signal: context.signal,
    fields: {
      meastypes: meastypes.length > 0 ? meastypes.join(",") : undefined,
      startdate,
      enddate,
      lastupdate,
      offset,
      category,
    },
  });

  const measurements: WithingsMeasurement[] = [];
  for (const group of objectArray(body.measuregrps, "measuregrps", providerResponseError)) {
    const groupId = optionalNumberLike(group.grpid) ?? null;
    // `attrib` is reported as-is: 1 means the device reading may belong to
    // another user of the same scale, not that it belongs to someone else, so
    // dropping it would lose measurements that are genuinely this account's.
    const attribution = optionalNumberLike(group.attrib) ?? null;
    // `getmeas` always reports a date, but a missing one must not discard the
    // whole page: the schema declares the time nullable, so report it as null.
    const timestamp = optionalNumberLike(group.date);
    for (const measure of objectArray(group.measures, "measures", providerResponseError)) {
      const meastype = optionalNumberLike(measure.type);
      const value = optionalNumberLike(measure.value);
      const exponent = optionalNumberLike(measure.unit);
      if (meastype === undefined || value === undefined || exponent === undefined) {
        throw providerResponseError("Withings measure is missing its type, value, or unit");
      }
      const type = withingsMeasureTypes[meastype];
      measurements.push({
        measuredAt: unixSecondsToIso(timestamp),
        timestamp: timestamp ?? null,
        groupId,
        attribution,
        meastype,
        name: type?.name ?? `Measure type ${meastype}`,
        unit: type?.unit ?? null,
        value: scaledMeasureValue(value, exponent),
      });
    }
  }

  return {
    measurements,
    timezone: optionalString(body.timezone) ?? null,
    updatetime: optionalNumberLike(body.updatetime) ?? null,
    more: hasMoreRows(body.more),
    nextOffset: nextPageOffset(body),
  };
}

interface WithingsActivity {
  date: string;
  timezone: string | null;
  steps: number | null;
  distance: number | null;
  elevation: number | null;
  soft: number | null;
  moderate: number | null;
  intense: number | null;
  active: number | null;
  calories: number | null;
  totalcalories: number | null;
  hrAverage: number | null;
  hrMin: number | null;
  hrMax: number | null;
}

async function listWithingsActivity(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
  const startdateymd = readYearMonthDay(input.startDate, "startDate");
  const enddateymd = readYearMonthDay(input.endDate, "endDate");
  const lastupdate = readUnixSeconds(input.lastupdate, "lastupdate");
  // Validated YYYY-MM-DD strings compare correctly as text.
  if (startdateymd !== undefined && enddateymd !== undefined && enddateymd < startdateymd) {
    throw providerInputError("endDate must not be earlier than startDate");
  }
  const offset = readOffset(input.offset);
  const dataFields = readActivityFields(input.dataFields);

  const body = await requestWithingsAction({
    action: "getactivity",
    path: withingsActivityPath,
    accessToken: context.accessToken,
    fetcher: context.fetcher,
    phase: "execute",
    signal: context.signal,
    fields: {
      startdateymd,
      enddateymd,
      lastupdate,
      offset,
      // `getactivity` returns only the fields listed here, so omitting the
      // parameter would come back with every metric missing.
      data_fields: (dataFields && dataFields.length > 0 ? dataFields : withingsActivityFields).join(","),
    },
  });

  const activities: WithingsActivity[] = readActivityRows(body).map((activity) => ({
    date: requiredResponseString(activity.date, "Withings activity date"),
    timezone: optionalString(activity.timezone) ?? null,
    steps: optionalNumberLike(activity.steps) ?? null,
    distance: optionalNumberLike(activity.distance) ?? null,
    elevation: optionalNumberLike(activity.elevation) ?? null,
    soft: optionalNumberLike(activity.soft) ?? null,
    moderate: optionalNumberLike(activity.moderate) ?? null,
    intense: optionalNumberLike(activity.intense) ?? null,
    active: optionalNumberLike(activity.active) ?? null,
    calories: optionalNumberLike(activity.calories) ?? null,
    totalcalories: optionalNumberLike(activity.totalcalories) ?? null,
    hrAverage: optionalNumberLike(activity.hr_average) ?? null,
    hrMin: optionalNumberLike(activity.hr_min) ?? null,
    hrMax: optionalNumberLike(activity.hr_max) ?? null,
  }));

  return {
    activities,
    more: hasMoreRows(body.more),
    nextOffset: nextPageOffset(body),
  };
}

/**
 * Read the activity rows of a response. Withings answers a single-day window with
 * one bare activity object instead of an `activities` list, so that shape is
 * wrapped as a one-row page rather than rejected.
 */
function readActivityRows(body: Record<string, unknown>): Array<Record<string, unknown>> {
  if (Array.isArray(body.activities)) {
    return objectArray(body.activities, "activities", providerResponseError);
  }
  if (typeof body.date === "string") {
    return [body];
  }
  throw providerResponseError("Withings activity response is missing the activities list");
}

/**
 * The offset for the next page, or null on the last page. Withings echoes an
 * `offset` even when `more` is 0, so reporting it unchanged would send a caller
 * that pages on `nextOffset` alone back to the same page forever.
 */
function nextPageOffset(body: Record<string, unknown>): number | null {
  return hasMoreRows(body.more) ? (optionalNumberLike(body.offset) ?? null) : null;
}

/**
 * Convert a Withings measure into its real value. The API reports an integer
 * value plus the power of ten to apply (`value * 10^unit`); a negative exponent
 * is applied as a division so the common cases (72.4 kg from 72400 with unit -3)
 * come out without binary floating-point noise.
 */
function scaledMeasureValue(value: number, exponent: number): number {
  return exponent >= 0 ? value * 10 ** exponent : value / 10 ** -exponent;
}

/** Withings reports pagination as `1` or `true`; anything else means the last page. */
function hasMoreRows(value: unknown): boolean {
  return value === true || optionalNumberLike(value) === 1;
}

function unixSecondsToIso(value: unknown): string | null {
  // Withings reports timestamps as numbers or numeric strings depending on the
  // webservice and the account, so both are accepted here.
  const seconds = optionalNumberLike(value);
  if (seconds === undefined) {
    return null;
  }
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function readMeasureTypes(input: Record<string, unknown>): number[] {
  const list = input.meastypes;
  if (list === undefined) {
    return [];
  }
  if (!Array.isArray(list)) {
    throw providerInputError("meastypes must be an array of measure type integers");
  }
  return list.map((item) => {
    const type = optionalNumber(item);
    if (type === undefined || !Number.isInteger(type) || type < 1) {
      throw providerInputError("meastypes item must be a positive measure type integer");
    }
    return type;
  });
}

function readActivityFields(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw providerInputError("dataFields must be an array of activity field names");
  }
  return value.map((item) => requiredInputString(item, "dataFields item"));
}

function readOffset(value: unknown): number | undefined {
  return readNonNegativeInteger(value, "offset");
}

/** `category` is 1 for real measures and 2 for user objectives. */
function readCategory(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const category = optionalNumber(value);
  if (category !== 1 && category !== 2) {
    throw providerInputError("category must be 1 (real measures) or 2 (user objectives)");
  }
  return category;
}

function readUnixSeconds(value: unknown, fieldName: string): number | undefined {
  return readNonNegativeInteger(value, `${fieldName} must be a UNIX timestamp in seconds`);
}

function readNonNegativeInteger(value: unknown, message: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const number = optionalNumber(value);
  if (number === undefined || !Number.isInteger(number) || number < 0) {
    throw providerInputError(message);
  }
  return number;
}

function readYearMonthDay(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const text = optionalString(value);
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw providerInputError(`${fieldName} must be a date in YYYY-MM-DD format`);
  }
  return text;
}
