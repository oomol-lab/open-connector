import {
  compactObject,
  nullableRawString,
  optionalBoolean,
  optionalRawString,
  requiredArray,
} from "../../core/cast.ts";
import { providerResponseError, requiredResponseRecord, requiredResponseString } from "../provider-runtime.ts";

// Project only documented metadata. Some older instances and custom nodes
// return extra fields, including credential data or upstream diagnostics.
export function credentialMetadata(payload: unknown): Record<string, unknown> {
  const row = requiredResponseRecord(payload, "n8n credential");
  const shared =
    row.shared === undefined
      ? undefined
      : requiredArray(row.shared, "credential shares", providerResponseError).map((item) => {
          const share = requiredResponseRecord(item, "credential share");
          return compactObject({
            id: optionalRawString(share.id),
            name: optionalRawString(share.name),
            role: optionalRawString(share.role),
            createdAt: optionalRawString(share.createdAt),
            updatedAt: optionalRawString(share.updatedAt),
          });
        });

  return compactObject({
    id: requiredResponseString(row.id, "credential id"),
    name: requiredResponseString(row.name, "credential name"),
    type: requiredResponseString(row.type, "credential type"),
    description: nullableRawString(row.description),
    createdAt: optionalRawString(row.createdAt),
    updatedAt: optionalRawString(row.updatedAt),
    isManaged: optionalBoolean(row.isManaged),
    isGlobal: optionalBoolean(row.isGlobal),
    isResolvable: optionalBoolean(row.isResolvable),
    resolvableAllowFallback: optionalBoolean(row.resolvableAllowFallback),
    resolverId: nullableRawString(row.resolverId),
    usageScope: optionalRawString(row.usageScope),
    shared,
  });
}

export function credentialPage(payload: unknown): Record<string, unknown> {
  const page = requiredResponseRecord(payload, "n8n credential page");
  return {
    data: requiredArray(page.data, "credentials", providerResponseError).map(credentialMetadata),
    nextCursor: nullableRawString(page.nextCursor) ?? null,
  };
}

export function credentialTestResult(payload: unknown): Record<string, unknown> {
  const { status } = requiredResponseRecord(payload, "n8n credential test");
  if (status !== "OK" && status !== "Error") throw providerResponseError("Invalid n8n credential test status.");
  return { status };
}
