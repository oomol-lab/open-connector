import type { OAuthProviderContext } from "../provider-executors.ts";

import { optionalString } from "../../core/cast.ts";
import {
  encodeNonDotPathSegment,
  providerInputError,
  providerResponseError,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
} from "../provider-runtime.ts";
import { microsoftGraphJson, microsoftGraphRequest } from "./microsoft-graph.ts";

const categories = "me/outlook/masterCategories";
const label = "Outlook mailbox settings";

function categoryPath(input: Record<string, unknown>): string {
  return categories + "/" + encodeNonDotPathSegment(requiredInputString(input.categoryId, "categoryId"));
}

async function listSettings(path: string, input: Record<string, unknown>, context: OAuthProviderContext) {
  const nextLink = optionalString(input.nextLink);
  if (nextLink && !URL.canParse(nextLink))
    throw providerInputError("An absolute Outlook continuation link is required.");
  const payload = await microsoftGraphJson<{ "value"?: unknown; "@odata.nextLink"?: unknown }>(nextLink ?? path, {
    ...context,
    label,
    allowNextLink: (target) => target === "/v1.0/" + path,
  });
  if (!Array.isArray(payload?.value)) throw providerResponseError("Invalid Outlook mailbox settings list.");
  return { items: payload.value, nextLink: optionalString(payload["@odata.nextLink"]) ?? null };
}

async function setting(path: string, context: OAuthProviderContext, method = "GET", body?: unknown) {
  const result = requiredResponseRecord(await microsoftGraphJson(path, { ...context, label, method, body }), label);
  requiredResponseString(result.id, label + " ID");
  return result;
}

async function deleteSetting(path: string, context: OAuthProviderContext) {
  await microsoftGraphRequest(path, { ...context, label, method: "DELETE" });
  return { success: true };
}

export const mailboxHandlers = {
  async list_categories(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    const { items, nextLink } = await listSettings(categories, input, context);
    return { categories: items, nextLink };
  },
  get_category(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return setting(categoryPath(input), context);
  },
  create_category(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return setting(categories, context, "POST", {
      displayName: requiredInputString(input.displayName, "displayName"),
      color: input.color,
    });
  },
  update_category(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return setting(categoryPath(input), context, "PATCH", { color: input.color });
  },
  delete_category(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return deleteSetting(categoryPath(input), context);
  },
};
