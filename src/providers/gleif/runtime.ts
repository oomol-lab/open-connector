import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { ProviderRequestContext } from "../provider-runtime.ts";

import {
  looseArray,
  optionalInteger,
  optionalRecord,
  optionalString,
  optionalStringOrNull,
  recordOrEmpty,
} from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerUserAgent,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  setSearchParams,
} from "../provider-runtime.ts";

const gleifUrl = "https://api.gleif.org/api/v1";

export const gleifActionHandlers: ProviderActionHandlers<"gleif", ProviderRuntimeHandler<ProviderRequestContext>> = {
  async search_entities(input, context) {
    const payload = await requestJson(context, "/lei-records", {
      "filter[entity.names]": literalFilter(requiredInputString(input.name, "name")),
      "filter[entity.legalAddress.country]": optionalString(input.country),
      ...pageQuery(input),
    });
    return { entities: looseArray(payload.data).map(readEntity), ...readPage(payload) };
  },

  async find_by_identifier(input, context) {
    const payload = await requestJson(context, "/lei-records", {
      ...identifierQuery(
        requiredInputString(input.type, "type"),
        literalFilter(requiredInputString(input.value, "value")).trim(),
      ),
      ...pageQuery(input),
    });
    return { entities: looseArray(payload.data).map(readEntity), ...readPage(payload) };
  },

  async get_entity(input, context) {
    const payload = await requestJson(context, entityPath(input));
    return { entity: readEntity(payload.data) };
  },

  async get_parents(input, context) {
    const path = entityPath(input);
    const payload = await requestJson(context, path);
    const relationships = recordOrEmpty(recordOrEmpty(payload.data).relationships);
    const [directParent, ultimateParent] = await Promise.all([
      requestParent(context, path, "direct-parent", relationships),
      requestParent(context, path, "ultimate-parent", relationships),
    ]);
    return { directParent, ultimateParent };
  },

  async list_children(input, context) {
    const level = optionalString(input.level) ?? "direct";
    const payload = await requestJson(context, `${entityPath(input)}/${level}-children`, pageQuery(input));
    return { entities: looseArray(payload.data).map(readEntity), ...readPage(payload) };
  },

  async list_isins(input, context) {
    const payload = await requestJson(context, `${entityPath(input)}/isins`, pageQuery(input));
    return {
      isins: looseArray(payload.data).map((entry) =>
        requiredResponseString(recordOrEmpty(recordOrEmpty(entry).attributes).isin, "GLEIF ISIN"),
      ),
      ...readPage(payload),
    };
  },
};

function entityPath(input: Record<string, unknown>): string {
  return `/lei-records/${encodePathSegment(requiredInputString(input.lei, "lei"))}`;
}

function pageQuery(input: Record<string, unknown>): Record<string, string> {
  return {
    "page[number]": String(optionalInteger(input.page) ?? 1),
    "page[size]": String(optionalInteger(input.limit) ?? 10),
  };
}

/** In a filter the API reads a comma as "or" and an exclamation mark at the start as "not". */
function literalFilter(value: string): string {
  return value.replace(/[,!]/g, " ");
}

function identifierQuery(type: string, value: string): Record<string, string> {
  switch (type) {
    case "bic":
      // A BIC of 8 characters means the head office, which the register stores with XXX at the end.
      return { "filter[bic]": value.length === 8 ? `${value}XXX` : value };
    case "isin":
      return { "filter[isin]": value };
    default:
      return { "filter[entity.registeredAs]": value };
  }
}

/** A record links either to the parent or to the reason why the entity did not report one. */
async function requestParent(
  context: ProviderRequestContext,
  path: string,
  kind: "direct-parent" | "ultimate-parent",
  relationships: Record<string, unknown>,
): Promise<{ entity: Record<string, unknown> | null; reason: string | null }> {
  const links = recordOrEmpty(recordOrEmpty(relationships[kind]).links);
  if (links["lei-record"]) {
    const payload = await requestJson(context, `${path}/${kind}`);
    return { entity: readEntity(payload.data), reason: null };
  }
  if (links["reporting-exception"]) {
    const payload = await requestJson(context, `${path}/${kind}-reporting-exception`);
    const exception = recordOrEmpty(recordOrEmpty(payload.data).attributes);
    return { entity: null, reason: optionalStringOrNull(exception.reason) };
  }
  return { entity: null, reason: null };
}

function readPage(payload: Record<string, unknown>): Record<string, number> {
  const pagination = recordOrEmpty(recordOrEmpty(payload.meta).pagination);
  return {
    page: optionalInteger(pagination.currentPage) ?? 1,
    pageCount: optionalInteger(pagination.lastPage) ?? 1,
    totalCount: optionalInteger(pagination.total) ?? 0,
  };
}

function readEntity(value: unknown): Record<string, unknown> {
  const attributes = requiredResponseRecord(recordOrEmpty(value).attributes, "GLEIF entity");
  const entity = recordOrEmpty(attributes.entity);
  const registration = recordOrEmpty(attributes.registration);
  return {
    lei: requiredResponseString(attributes.lei, "GLEIF LEI"),
    legalName: requiredResponseString(recordOrEmpty(entity.legalName).name, "GLEIF legal name"),
    otherNames: [...looseArray(entity.otherNames), ...looseArray(entity.transliteratedOtherNames)].flatMap((entry) => {
      const { name, type } = recordOrEmpty(entry);
      return optionalString(name) ? [{ name: optionalString(name), type: optionalStringOrNull(type) }] : [];
    }),
    status: optionalStringOrNull(entity.status),
    category: optionalStringOrNull(entity.category),
    jurisdiction: optionalStringOrNull(entity.jurisdiction),
    registrationNumber: optionalStringOrNull(entity.registeredAs),
    registrationAuthority: optionalStringOrNull(recordOrEmpty(entity.registeredAt).id),
    createdOn: optionalString(entity.creationDate)?.slice(0, 10) ?? null,
    legalAddress: readAddress(entity.legalAddress),
    headquartersAddress: readAddress(entity.headquartersAddress),
    bics: looseArray(attributes.bic).flatMap((bic) => optionalString(bic) ?? []),
    leiStatus: optionalStringOrNull(registration.status),
    leiRenewalDate: optionalString(registration.nextRenewalDate)?.slice(0, 10) ?? null,
    leiUpdatedAt: optionalStringOrNull(registration.lastUpdateDate),
  };
}

function readAddress(value: unknown): Record<string, unknown> | null {
  const address = optionalRecord(value);
  return address
    ? {
        lines: looseArray(address.addressLines).flatMap((line) => optionalString(line) ?? []),
        city: optionalStringOrNull(address.city),
        region: optionalStringOrNull(address.region),
        country: optionalStringOrNull(address.country),
        postalCode: optionalStringOrNull(address.postalCode),
      }
    : null;
}

async function requestJson(
  context: ProviderRequestContext,
  path: string,
  query: Record<string, string | undefined> = {},
): Promise<Record<string, unknown>> {
  const url = new URL(`${gleifUrl}${path}`);
  setSearchParams(url, query);
  return runProviderRequest({ label: "GLEIF", signal: context.signal }, async (signal) => {
    const response = await context.fetcher(url, {
      headers: { "accept": "application/vnd.api+json", "user-agent": providerUserAgent },
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "GLEIF returned invalid JSON",
      invalidJsonFallback: response.ok ? undefined : (text) => text.trim(),
    });
    if (!response.ok) {
      const error = recordOrEmpty(looseArray(optionalRecord(payload)?.errors)[0]);
      const message = optionalString(error.detail) ?? `GLEIF request failed with status ${response.status}`;
      throw new ProviderRequestError(response.status, message, payload);
    }
    return requiredResponseRecord(payload, "GLEIF response");
  });
}
