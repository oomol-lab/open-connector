import type { OAuthProviderContext } from "../provider-executors.ts";

import { compactObject, optionalRecord, optionalString, requiredStringArray } from "../../core/cast.ts";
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
const rules = "me/mailFolders/inbox/messageRules";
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
    allowNextLink: (target) =>
      target === "/v1.0/" + path || (path === rules && target === "/v1.0/me/mailFolders('inbox')/messageRules"),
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

function rulePath(input: Record<string, unknown>): string {
  return rules + "/" + encodeNonDotPathSegment(requiredInputString(input.ruleId, "ruleId"));
}

function predicates(value: unknown) {
  const source = optionalRecord(value);
  if (!source) return undefined;
  const result = { ...source };
  for (const key of ["fromAddresses", "sentToAddresses"]) {
    if (source[key] !== undefined)
      result[key] = requiredStringArray(source[key], key, providerInputError).map((address) => ({
        emailAddress: { address },
      }));
  }
  return result;
}

const ruleEffects = new Set([
  "assignCategories",
  "moveToFolder",
  "copyToFolder",
  "markAsRead",
  "markImportance",
  "stopProcessingRules",
]);

function rulePayload(input: Record<string, unknown>) {
  const actions = optionalRecord(input.actions);
  if (actions && Object.keys(actions).some((key) => !ruleEffects.has(key)))
    throw providerInputError("Unsupported Outlook rule action.");
  return compactObject({
    displayName: input.displayName,
    sequence: input.sequence,
    isEnabled: input.isEnabled,
    actions,
    conditions: predicates(input.conditions),
    exceptions: predicates(input.exceptions),
  });
}

// Graph includes empty address collections and false flags for inactive effects.
// A PATCH that only changes the conditions or enables the rule can still trigger
// existing forwarding, redirection or deletion actions that we don't offer.
function assertEditableRule(existing: Record<string, unknown>): void {
  const current = requiredResponseRecord(existing.actions, "Outlook inbox rule actions");
  for (const [key, value] of Object.entries(current)) {
    if (ruleEffects.has(key) || value == null || value === false || (Array.isArray(value) && value.length === 0))
      continue;
    throw providerInputError("This rule has unsupported actions. Only disabling the rule is supported.");
  }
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
  async list_inbox_rules(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    const { items, nextLink } = await listSettings(rules, input, context);
    return { rules: items, nextLink };
  },
  get_inbox_rule(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return setting(rulePath(input), context);
  },
  create_inbox_rule(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return setting(rules, context, "POST", rulePayload(input));
  },
  async update_inbox_rule(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    const path = rulePath(input);
    const changes = rulePayload(input);
    const disabling = changes.isEnabled === false && Object.keys(changes).length === 1;
    if (!disabling) assertEditableRule(await setting(path, context));
    return setting(path, context, "PATCH", changes);
  },
  delete_inbox_rule(input: Record<string, unknown>, context: OAuthProviderContext): Promise<unknown> {
    return deleteSetting(rulePath(input), context);
  },
};
