import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import {
  looseArray,
  optionalInteger,
  optionalNumberLike,
  optionalRecord,
  optionalString,
  optionalStringOrNull,
  recordOrEmpty,
  requiredStringArray,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerUserAgent,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  setSearchParams,
} from "../provider-runtime.ts";

const valetUrl = "https://www.bankofcanada.ca/valet";
const defaultRecent = 10;
/** The name of the column with the date. Series without dates have another one. */
const dateColumn = "d";

interface Period {
  recent?: number;
  startDate?: string;
  endDate?: string;
}

export const bankOfCanadaActionHandlers: ProviderActionHandlers<
  "bank_of_canada",
  ProviderRuntimeHandler<ProviderRequestContext>
> = {
  async search_series(input, context) {
    const payload = await search("series", input, context);
    return { series: Object.entries(recordOrEmpty(payload.series)).map(readSeries), ...readPage(payload) };
  },

  async search_groups(input, context) {
    const payload = await search("groups", input, context);
    return {
      groups: Object.entries(recordOrEmpty(payload.groups)).map(([id, group]) => readGroup(id, group)),
      ...readPage(payload),
    };
  },

  async get_observations(input, context) {
    const ids = requiredStringArray(input.series, "series", providerInputError);
    const period = readPeriod(input);
    const payload = await requestObservations(context, ids.map(encodePathSegment).join(","), period);
    return { series: readObservations(payload, period) };
  },

  async get_group_observations(input, context) {
    const id = requiredInputString(input.group, "group");
    const period = readPeriod(input);
    const payload = await requestObservations(context, `group/${encodePathSegment(id)}`, period);
    return { group: readGroup(id, payload.groupDetail), series: readObservations(payload, period) };
  },
};

function search(
  kind: "series" | "groups",
  input: Record<string, unknown>,
  context: ProviderRequestContext,
): Promise<Record<string, unknown>> {
  return requestJson(context, `/search/${kind}`, {
    search: requiredInputString(input.query, "query"),
    page: String(optionalInteger(input.page) ?? 1),
  });
}

function requestObservations(
  context: ProviderRequestContext,
  path: string,
  period: Period,
): Promise<Record<string, unknown>> {
  return requestJson(context, `/observations/${path}/json`, {
    recent: period.recent?.toString(),
    start_date: period.startDate,
    end_date: period.endDate,
    order_dir: "desc",
  });
}

function readPeriod(input: Record<string, unknown>): Period {
  const recent = optionalInteger(input.recent);
  const startDate = optionalString(input.startDate);
  const endDate = optionalString(input.endDate);
  if (startDate === undefined && endDate === undefined) {
    return { recent: recent ?? defaultRecent };
  }
  if (recent !== undefined) {
    throw providerInputError("recent can't be combined with startDate or endDate");
  }
  return { startDate, endDate };
}

function readPage(payload: Record<string, unknown>): Record<string, number> {
  const pages = recordOrEmpty(payload.pages);
  return {
    page: optionalInteger(pages.current) ?? 1,
    pageCount: optionalInteger(pages.last) ?? 1,
    totalCount: optionalInteger(pages.totalItems) ?? 0,
  };
}

function readGroup(id: string, value: unknown): Record<string, unknown> {
  const group = recordOrEmpty(value);
  return {
    id,
    label: optionalStringOrNull(group.label),
    description: optionalStringOrNull(group.description),
  };
}

function readSeries([id, value]: [string, unknown]): Record<string, unknown> {
  const metadata = recordOrEmpty(recordOrEmpty(value).metadata);
  return {
    ...readGroup(id, value),
    unit: optionalStringOrNull(metadata.unit),
    frequency: optionalStringOrNull(metadata.frequency),
  };
}

/**
 * The API returns one row per day with a column for each series that has a value on it. For series without dates it
 * ignores the period and returns every row.
 */
function readObservations(payload: Record<string, unknown>, period: Period): Record<string, unknown>[] {
  const rows = looseArray(payload.observations).map(recordOrEmpty);
  return Object.entries(recordOrEmpty(payload.seriesDetail)).map(([id, detail]) => {
    const keyColumn = optionalString(recordOrEmpty(recordOrEmpty(detail).dimension).key) ?? dateColumn;
    if (keyColumn !== dateColumn && period.recent === undefined) {
      throw providerInputError(`${id} has no dates, so use recent instead of startDate and endDate`);
    }
    const observations = rows.flatMap((row) => {
      const cell = optionalRecord(row[id]);
      return cell
        ? [
            {
              key: requiredResponseString(row[keyColumn], "Bank of Canada observation key"),
              value: optionalNumberLike(cell.v) ?? optionalStringOrNull(cell.v),
            },
          ]
        : [];
    });
    return { ...readSeries([id, detail]), observations: observations.slice(0, period.recent) };
  });
}

async function requestJson(
  context: ProviderRequestContext,
  path: string,
  query: Record<string, string | undefined>,
): Promise<Record<string, unknown>> {
  const url = new URL(`${valetUrl}${path}`);
  setSearchParams(url, query);
  return runProviderRequest({ label: "Bank of Canada", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(url, {
      headers: { "accept": "application/json", "user-agent": providerUserAgent },
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "Bank of Canada returned invalid JSON",
      invalidJsonFallback: response.ok ? undefined : (text) => text.trim(),
    });
    if (!response.ok) {
      const message =
        optionalString(optionalRecord(payload)?.message) ??
        `Bank of Canada request failed with status ${response.status}`;
      throw new ProviderRequestError(response.status, message, payload);
    }
    return requiredResponseRecord(payload, "Bank of Canada response");
  });
}
