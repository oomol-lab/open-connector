import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { IntegrationDefinition } from "../../triggers/common/integration.ts";
import type { PollDefinition } from "../../triggers/common/poll.ts";
import type { ProviderActionHandlers } from "../provider-executors.ts";
import type { OAuthProviderContext } from "../provider-executors.ts";

import { compactObject, optionalString, requiredBoolean, requiredRecord } from "../../core/cast.ts";
import { storeResponseInTransit } from "../../core/request.ts";
import { defineOAuthProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import {
  encodeNonDotPathSegment,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  providerInputError,
  requiredInputString,
  ProviderRequestError,
} from "../provider-runtime.ts";
import { addAttachment, deleteAttachment, withMessageAttachments } from "./attachment-upload.ts";
import { mailboxHandlers } from "./mailbox-settings.ts";
import { microsoftGraphJson, microsoftGraphRequest } from "./microsoft-graph.ts";
import { batchMessages, messageHeaders, messagePatch } from "./outlook-messages.ts";
import { outlookMessageReceived } from "./trigger-on-message-received.ts";

const outlookGraphBaseUrl = "https://graph.microsoft.com/v1.0";

export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "outlook",
  baseUrl: outlookGraphBaseUrl,
  auth: { type: "oauth_bearer" },
  skipDnsValidation: true,
});

type OutlookRuntimeDeps = OAuthProviderContext;

type OutlookActionHandler = (input: Record<string, unknown>, deps: OutlookRuntimeDeps) => Promise<unknown>;

interface OutlookRequestInput {
  accessToken: string;
  fetcher: typeof fetch;
  signal?: AbortSignal;
  method?: string;
  query?: Record<string, string | undefined>;
  absoluteUrlPolicy?: "mailFolders" | "messages" | ((pathname: string) => boolean);
  headers?: Record<string, string>;
  body?: unknown;
}

const outlookActionHandlers: ProviderActionHandlers<"outlook", OutlookActionHandler> = {
  list_attachments: listAttachments,
  download_attachment: downloadAttachment,
  get_profile(_input, deps) {
    return getProfile(deps);
  },
  list_mail_folders(input, deps) {
    return listMailFolders(input, deps);
  },
  get_mail_folder(input, deps) {
    return outlookJsonRequest(mailFolderPath(input.mailFolderId), {
      ...deps,
      query: { $select: Array.isArray(input.select) ? input.select.join(",") : undefined },
    });
  },
  list_child_folders(input, deps) {
    return listMailFolders(
      input,
      deps,
      encodeNonDotPathSegment(requiredInputString(input.mailFolderId, "mailFolderId")),
    );
  },
  create_mail_folder(input, deps) {
    const path =
      input.parentFolderId === undefined ? "me/mailFolders" : mailFolderPath(input.parentFolderId) + "/childFolders";
    return outlookJsonRequest(path, {
      ...deps,
      body: { displayName: requiredInputString(input.displayName, "displayName"), isHidden: input.isHidden },
    });
  },
  update_mail_folder(input, deps) {
    return outlookJsonRequest(mailFolderPath(input.mailFolderId), {
      ...deps,
      method: "PATCH",
      body: { displayName: requiredInputString(input.displayName, "displayName") },
    });
  },
  move_mail_folder(input, deps) {
    return outlookJsonRequest(mailFolderPath(input.mailFolderId) + "/move", {
      ...deps,
      body: { destinationId: requiredInputString(input.destinationId, "destinationId") },
    });
  },
  async delete_mail_folder(input, deps) {
    await outlookRequest(mailFolderPath(input.mailFolderId), { ...deps, method: "DELETE" });
    return { success: true };
  },
  batch_get_messages: (input, deps) => batchMessages(input, deps, "GET"),
  batch_move_messages: (input, deps) =>
    batchMessages(input, deps, "POST", requiredInputString(input.destinationId, "destinationId")),
  batch_archive_messages: (input, deps) => batchMessages(input, deps, "POST", "archive"),
  batch_update_messages: (input, deps) => batchMessages(input, deps, "PATCH"),
  batch_delete_messages: (input, deps) => batchMessages(input, deps, "DELETE"),
  search_messages: (input, deps) => listMessages(input, deps, true),
  update_message(input, deps) {
    return outlookJsonRequest(
      "me/messages/" + encodeNonDotPathSegment(requiredInputString(input.messageId, "messageId")),
      {
        ...deps,
        method: "PATCH",
        headers: messageHeaders(input),
        body: messagePatch(input),
      },
    );
  },
  copy_message(input, deps) {
    return transferMessage(input, requiredInputString(input.destinationId, "destinationId"), deps, "copy");
  },
  list_messages(input, deps) {
    return listMessages(input, deps);
  },
  get_message(input, deps) {
    return getMessage(input, deps);
  },
  move_message(input, deps) {
    return transferMessage(input, requiredInputString(input.destinationId, "destinationId"), deps, "move");
  },
  archive_message(input, deps) {
    return transferMessage(input, "archive", deps, "move");
  },
  async delete_message(input, { accessToken, fetcher, signal }) {
    await outlookRequest(`me/messages/${encodeURIComponent(requiredInputString(input.messageId, "messageId"))}`, {
      accessToken,
      fetcher,
      signal,
      method: "DELETE",
    });
    return { success: true };
  },
  set_message_read(input, { accessToken, fetcher, signal }) {
    return outlookJsonRequest(`me/messages/${encodeURIComponent(requiredInputString(input.messageId, "messageId"))}`, {
      accessToken,
      fetcher,
      signal,
      method: "PATCH",
      headers: messageHeaders(input),
      body: { isRead: requiredBoolean(input.isRead, "isRead", providerInputError) },
    });
  },
  create_draft(input, deps) {
    return createDraft(input, deps);
  },
  update_draft(input, deps) {
    return updateDraft(input, deps);
  },
  send_draft(input, deps) {
    return sendDraft(input, deps);
  },
  send_email(input, deps) {
    return sendEmail(input, deps);
  },
  reply_email: (input, deps) => respondToMessage("reply", input, deps),
  reply_all: (input, deps) => respondToMessage("replyAll", input, deps),
  forward_email: (input, deps) => respondToMessage("forward", input, deps),
  create_reply_draft: (input, deps) => respondToMessage("createReply", input, deps),
  create_reply_all_draft: (input, deps) => respondToMessage("createReplyAll", input, deps),
  create_forward_draft: (input, deps) => respondToMessage("createForward", input, deps),
  add_attachment: addAttachment,
  delete_attachment: deleteAttachment,
  get_mailbox_settings(_input, deps) {
    return getMailboxSettings(deps);
  },
  update_mailbox_settings(input, deps) {
    return updateMailboxSettings(input, deps);
  },
  ...mailboxHandlers,
};

export const executors: ProviderExecutors = defineOAuthProviderExecutors("outlook", outlookActionHandlers);

export const credentialValidators: CredentialValidators = {
  async oauth2(input, { fetcher }) {
    const profile = await outlookJsonRequest<{
      id?: unknown;
      displayName?: unknown;
      mail?: unknown;
      userPrincipalName?: unknown;
    }>("me", {
      accessToken: input.accessToken,
      fetcher,
      query: {
        $select: ["id", "displayName", "mail", "userPrincipalName"].join(","),
      },
    });
    const accountId = requiredString(profile.id, "outlook current account id");
    const displayName = typeof profile.displayName === "string" ? profile.displayName : undefined;
    const mail = typeof profile.mail === "string" ? profile.mail : undefined;
    const userPrincipalName = typeof profile.userPrincipalName === "string" ? profile.userPrincipalName : undefined;
    return {
      profile: {
        accountId,
        displayName: mail ?? userPrincipalName ?? displayName ?? accountId,
      },
      metadata: {
        currentAccount: profile,
      },
    };
  },
};

export async function outlookJsonRequest<T>(pathOrUrl: string, input: OutlookRequestInput): Promise<T> {
  return microsoftGraphJson(pathOrUrl, graphRequestOptions(input));
}

async function outlookRequest(pathOrUrl: string, input: OutlookRequestInput): Promise<Response> {
  return microsoftGraphRequest(pathOrUrl, graphRequestOptions(input));
}

function graphRequestOptions(input: OutlookRequestInput) {
  return {
    accessToken: input.accessToken,
    fetcher: input.fetcher,
    signal: input.signal,
    method: input.method,
    query: input.query,
    headers: input.headers,
    body: input.body,
    allowNextLink:
      typeof input.absoluteUrlPolicy === "function"
        ? input.absoluteUrlPolicy
        : input.absoluteUrlPolicy === "mailFolders"
          ? isAllowedOutlookMailFolderNextLinkPath
          : isAllowedOutlookMessageNextLinkPath,
    refineErrorMessage: refineOutlookErrorMessage,
    label: "Outlook",
  };
}

function isAllowedOutlookMessageNextLinkPath(pathname: string, allowDelta = true) {
  const normalizedPath = trimTrailingSlash(pathname);
  const segments = normalizedPath.split("/").filter(Boolean);

  // Delta continuation links (@odata.nextLink inside a delta round and
  // @odata.deltaLink) end in a trailing `delta` segment on the two
  // folder-scoped message-collection shapes. Graph tracks message changes per
  // folder, so `/v1.0/me/messages/delta` is not admitted.
  if (allowDelta && segments.length > 4 && segments[segments.length - 1] === "delta") {
    segments.pop();
  }

  if (segments[0] !== "v1.0") {
    return false;
  }
  if (segments[1] !== "me") {
    return false;
  }
  if (segments.length === 3 && segments[2] === "messages") {
    return true;
  }
  if (segments.length === 4 && isParenthesizedMailFoldersSegment(segments[2]) && segments[3] === "messages") {
    return true;
  }
  return segments.length === 5 && segments[2] === "mailFolders" && segments[3] !== "" && segments[4] === "messages";
}

// Graph's @odata.nextLink uses the OData parenthesized-key form for
// folder-scoped listings: /v1.0/me/mailFolders('{id}')/messages.
function isParenthesizedMailFoldersSegment(segment: string) {
  return segment.startsWith("mailFolders('") && segment.endsWith("')") && segment.length > "mailFolders('')".length;
}

function isAllowedOutlookMailFolderNextLinkPath(pathname: string) {
  const normalizedPath = trimTrailingSlash(pathname);
  const segments = normalizedPath.split("/").filter(Boolean);

  if (segments[0] !== "v1.0") {
    return false;
  }
  return segments[1] === "me" && segments.length === 3 && segments[2] === "mailFolders";
}

// A continuation must name the same parent in either of Graph's key forms.
function collectionNextLink(collection: string, parenthesized: string) {
  return (pathname: string) => {
    try {
      const path = trimTrailingSlash(pathname)
        .split("/")
        .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
        .join("/");
      return path === "/v1.0/" + collection || path === "/v1.0/" + parenthesized;
    } catch {
      return false;
    }
  };
}

function trimTrailingSlash(value: string) {
  let normalizedValue = value;
  while (normalizedValue.endsWith("/") && normalizedValue.length > 1) {
    normalizedValue = normalizedValue.slice(0, -1);
  }
  return normalizedValue;
}

function refineOutlookErrorMessage(code: string, message: string): string {
  return code === "InefficientFilter"
    ? `${message} When filter and orderby are combined, include every orderby property in filter, in the same order and before other filter properties.`
    : message;
}

async function getProfile({ accessToken, fetcher }: OutlookRuntimeDeps) {
  return outlookJsonRequest("me", {
    accessToken,
    fetcher,
    query: {
      $select: ["id", "displayName", "mail", "userPrincipalName"].join(","),
    },
  });
}

function mailFolderPath(folder: unknown): string {
  return "me/mailFolders/" + encodeNonDotPathSegment(requiredInputString(folder, "mailFolderId"));
}

async function listMailFolders(input: Record<string, unknown>, context: OutlookRuntimeDeps, parentId?: string) {
  const collection = parentId ? `me/mailFolders/${parentId}/childFolders` : "me/mailFolders";
  const pathOrUrl = optionalString(input.nextLink) ?? collection;
  const query =
    typeof input.nextLink === "string"
      ? undefined
      : compactObject({
          includeHiddenFolders:
            typeof input.includeHiddenFolders === "boolean" ? String(input.includeHiddenFolders) : undefined,
          $top: typeof input.top === "number" ? String(input.top) : undefined,
          $select: Array.isArray(input.select) ? input.select.join(",") : undefined,
        });

  const payload = await outlookJsonRequest<{
    "value"?: unknown[];
    "@odata.nextLink"?: unknown;
  }>(pathOrUrl, {
    ...context,
    query,
    absoluteUrlPolicy: parentId
      ? collectionNextLink(collection, `me/mailFolders('${parentId}')/childFolders`)
      : "mailFolders",
  });

  return {
    mailFolders: Array.isArray(payload.value) ? payload.value : [],
    nextLink: typeof payload["@odata.nextLink"] === "string" ? payload["@odata.nextLink"] : null,
  };
}

async function listMessages(
  input: Record<string, unknown>,
  { accessToken, fetcher, signal }: OutlookRuntimeDeps,
  search = false,
) {
  // A nextLink continues the current page sequence; a deltaLink starts the
  // next delta round. Both are opaque Graph URLs checked by the allowlist.
  const followUpLink =
    typeof input.nextLink === "string"
      ? input.nextLink
      : typeof input.deltaLink === "string"
        ? input.deltaLink
        : undefined;
  const folderId =
    typeof input.mailFolderId === "string"
      ? encodeNonDotPathSegment(requiredInputString(input.mailFolderId, "mailFolderId"))
      : undefined;
  const folderPath = folderId ? `me/mailFolders/${folderId}/messages` : undefined;
  // Graph tracks message changes per folder: there is no mailbox-wide
  // messages/delta, so a delta listing needs a folder.
  if (followUpLink === undefined && input.delta === true && folderPath === undefined) {
    throw providerInputError("mailFolderId is required when delta is true.");
  }
  const collectionPath = folderPath ?? "me/messages";
  const pathOrUrl = followUpLink ?? (input.delta === true ? `${collectionPath}/delta` : collectionPath);
  const query =
    followUpLink !== undefined
      ? undefined
      : compactObject({
          $top: typeof input.top === "number" ? String(input.top) : undefined,
          $filter: typeof input.filter === "string" ? input.filter : undefined,
          $search: search ? JSON.stringify(requiredInputString(input.query, "query")) : undefined,
          $orderby: typeof input.orderby === "string" ? input.orderby : undefined,
          $select: Array.isArray(input.select) ? input.select.join(",") : undefined,
        });
  const payload = await outlookJsonRequest<{
    "value"?: unknown[];
    "@odata.nextLink"?: unknown;
    "@odata.deltaLink"?: unknown;
  }>(pathOrUrl, {
    accessToken,
    fetcher,
    signal,
    absoluteUrlPolicy: !search
      ? "messages"
      : folderId
        ? collectionNextLink(collectionPath, `me/mailFolders('${folderId}')/messages`)
        : (path) => isAllowedOutlookMessageNextLinkPath(path, false),
    query,
    headers: messageHeaders(input),
  });

  // Rows stay raw: a delta round reports removals as `{ id, "@removed": {...} }`.
  return {
    messages: Array.isArray(payload.value) ? payload.value : [],
    nextLink: typeof payload["@odata.nextLink"] === "string" ? payload["@odata.nextLink"] : null,
    deltaLink: typeof payload["@odata.deltaLink"] === "string" ? payload["@odata.deltaLink"] : null,
  };
}

async function getMessage(input: Record<string, unknown>, context: OutlookRuntimeDeps) {
  const query = compactObject({
    $select: Array.isArray(input.select) ? input.select.join(",") : undefined,
  });
  return outlookJsonRequest(
    "me/messages/" + encodeNonDotPathSegment(requiredInputString(input.messageId, "messageId")),
    {
      ...context,
      query,
      headers: messageHeaders(input),
    },
  );
}

async function transferMessage(
  input: Record<string, unknown>,
  destinationId: string,
  { accessToken, fetcher, signal }: OutlookRuntimeDeps,
  operation: "copy" | "move",
) {
  return outlookJsonRequest(
    `me/messages/${encodeNonDotPathSegment(requiredInputString(input.messageId, "messageId"))}/${operation}`,
    {
      accessToken,
      fetcher,
      signal,
      method: "POST",
      headers: messageHeaders(input),
      body: { destinationId },
    },
  );
}

async function createDraft(input: Record<string, unknown>, context: OutlookRuntimeDeps) {
  const message = buildMessageWritePayload(input, { requireSubject: true, requireBody: true });
  const body = await withMessageAttachments(message, input.attachments, context);
  return outlookJsonRequest("me/messages", { ...context, body });
}

async function updateDraft(input: Record<string, unknown>, { accessToken, fetcher }: OutlookRuntimeDeps) {
  return outlookJsonRequest(`me/messages/${encodeURIComponent(String(input.messageId))}`, {
    accessToken,
    fetcher,
    method: "PATCH",
    body: buildMessageWritePayload(input, {
      requireSubject: false,
      requireBody: false,
    }),
  });
}

async function sendDraft(input: Record<string, unknown>, { accessToken, fetcher }: OutlookRuntimeDeps) {
  await outlookRequest(`me/messages/${encodeURIComponent(String(input.messageId))}/send`, {
    accessToken,
    fetcher,
    method: "POST",
  });

  return { success: true };
}

async function sendEmail(input: Record<string, unknown>, context: OutlookRuntimeDeps) {
  const message = buildMessageWritePayload(input, { requireSubject: true, requireBody: true });
  const body = compactObject({
    message: await withMessageAttachments(message, input.attachments, context),
    saveToSentItems: input.saveToSentItems === false ? false : undefined,
  });

  await outlookRequest("me/sendMail", {
    ...context,
    method: "POST",
    body,
  });

  return { success: true };
}

async function respondToMessage(
  operation: "reply" | "replyAll" | "forward" | "createReply" | "createReplyAll" | "createForward",
  input: Record<string, unknown>,
  { accessToken, fetcher, signal }: OutlookRuntimeDeps,
) {
  if (input.comment !== undefined && input.body !== undefined) {
    throw providerInputError("Specify either comment or body, not both.");
  }
  const id = encodeNonDotPathSegment(requiredInputString(input.messageId, "messageId"));
  const draft = operation.startsWith("create");
  const messagePayload = buildReplyMessagePayload(input);
  // Graph permits an empty comment for sends and a bodyless POST for reply drafts.
  const body = compactObject({
    comment: input.comment ?? (!draft && input.body === undefined ? "" : undefined),
    message: Object.keys(messagePayload).length > 0 ? messagePayload : undefined,
  });

  const path = `me/messages/${id}/${operation}`;
  const options = { accessToken, fetcher, signal, method: "POST", body: Object.keys(body).length ? body : undefined };
  if (draft) {
    const result = requiredResponseRecord(await outlookJsonRequest(path, options), "Outlook draft");
    requiredResponseString(result.id, "Outlook draft ID");
    return result;
  }
  await outlookRequest(path, options);
  return { success: true };
}

async function getMailboxSettings({ accessToken, fetcher, signal }: OutlookRuntimeDeps) {
  return outlookJsonRequest("me/mailboxSettings", {
    accessToken,
    fetcher,
    signal,
  });
}

async function updateMailboxSettings(
  input: Record<string, unknown>,
  { accessToken, fetcher, signal }: OutlookRuntimeDeps,
) {
  return outlookJsonRequest("me/mailboxSettings", {
    accessToken,
    fetcher,
    signal,
    method: "PATCH",
    body: buildMailboxSettingsPayload(input),
  });
}

function buildMessageWritePayload(
  input: Record<string, unknown>,
  options: {
    requireSubject: boolean;
    requireBody: boolean;
  },
) {
  const payload = compactObject({
    subject:
      typeof input.subject === "string"
        ? input.subject
        : options.requireSubject
          ? requiredString(input.subject, "subject")
          : undefined,
    body:
      typeof input.body === "string"
        ? {
            contentType: normalizeMessageBodyContentType(input.isHtml),
            content: input.body,
          }
        : options.requireBody
          ? {
              contentType: normalizeMessageBodyContentType(input.isHtml),
              content: requiredString(input.body, "body"),
            }
          : undefined,
    toRecipients: normalizeRecipients(input.toRecipients),
    ccRecipients: normalizeRecipients(input.ccRecipients),
    bccRecipients: normalizeRecipients(input.bccRecipients),
    replyTo: normalizeRecipients(input.replyTo),
    importance: typeof input.importance === "string" ? input.importance : undefined,
    categories: Array.isArray(input.categories) ? input.categories.map(String) : undefined,
  });

  return payload;
}

function buildReplyMessagePayload(input: Record<string, unknown>) {
  return compactObject({
    body:
      typeof input.body === "string"
        ? {
            contentType: normalizeMessageBodyContentType(input.isHtml),
            content: input.body,
          }
        : undefined,
    toRecipients: normalizeRecipients(input.toRecipients),
    ccRecipients: normalizeRecipients(input.ccRecipients),
    bccRecipients: normalizeRecipients(input.bccRecipients),
  });
}

function normalizeMessageBodyContentType(value: unknown) {
  return value === true ? "HTML" : "Text";
}

function normalizeRecipients(value: unknown) {
  if (!Array.isArray(value)) {
    return undefined;
  }
  if (value.length === 0) {
    return [];
  }

  return value.map((item) => {
    if (typeof item === "string") {
      return {
        emailAddress: {
          address: item,
        },
      };
    }

    const object = asObject(item);
    return {
      emailAddress: compactObject({
        address: requiredString(object.address, "address"),
        name: typeof object.name === "string" ? object.name : undefined,
      }),
    };
  });
}

function buildMailboxSettingsPayload(input: Record<string, unknown>) {
  return compactObject({
    automaticRepliesSetting:
      input.automaticRepliesSetting && typeof input.automaticRepliesSetting === "object"
        ? buildAutomaticRepliesSettingPayload(asObject(input.automaticRepliesSetting))
        : undefined,
    dateFormat: optionalString(input.dateFormat),
    delegateMeetingMessageDeliveryOptions:
      typeof input.delegateMeetingMessageDeliveryOptions === "string"
        ? input.delegateMeetingMessageDeliveryOptions
        : undefined,
    language:
      input.language && typeof input.language === "object" ? buildLanguagePayload(asObject(input.language)) : undefined,
    timeFormat: optionalString(input.timeFormat),
    timeZone: typeof input.timeZone === "string" ? input.timeZone : undefined,
    workingHours:
      input.workingHours && typeof input.workingHours === "object"
        ? buildWorkingHoursPayload(asObject(input.workingHours))
        : undefined,
  });
}

function buildAutomaticRepliesSettingPayload(value: Record<string, unknown>) {
  return compactObject({
    status: typeof value.status === "string" ? value.status : undefined,
    externalAudience: typeof value.externalAudience === "string" ? value.externalAudience : undefined,
    scheduledStartDateTime:
      value.scheduledStartDateTime && typeof value.scheduledStartDateTime === "object"
        ? buildDateTimeTimeZonePayload(asObject(value.scheduledStartDateTime))
        : undefined,
    scheduledEndDateTime:
      value.scheduledEndDateTime && typeof value.scheduledEndDateTime === "object"
        ? buildDateTimeTimeZonePayload(asObject(value.scheduledEndDateTime))
        : undefined,
    internalReplyMessage: typeof value.internalReplyMessage === "string" ? value.internalReplyMessage : undefined,
    externalReplyMessage: typeof value.externalReplyMessage === "string" ? value.externalReplyMessage : undefined,
  });
}

function buildLanguagePayload(value: Record<string, unknown>) {
  return compactObject({
    locale: requiredString(value.locale, "locale"),
    displayName: typeof value.displayName === "string" ? value.displayName : undefined,
  });
}

function buildWorkingHoursPayload(value: Record<string, unknown>) {
  return compactObject({
    daysOfWeek: Array.isArray(value.daysOfWeek) ? value.daysOfWeek.map(String) : undefined,
    startTime: typeof value.startTime === "string" ? value.startTime : undefined,
    endTime: typeof value.endTime === "string" ? value.endTime : undefined,
    timeZone:
      typeof value.timeZone === "string"
        ? { name: value.timeZone }
        : value.timeZone && typeof value.timeZone === "object"
          ? compactObject({
              name: requiredString(asObject(value.timeZone).name, "timeZone.name"),
            })
          : undefined,
  });
}

function buildDateTimeTimeZonePayload(value: Record<string, unknown>) {
  return {
    dateTime: requiredString(value.dateTime, "dateTime"),
    timeZone: requiredString(value.timeZone, "timeZone"),
  };
}

function requiredString(value: unknown, field: string) {
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }

  throw new ProviderRequestError(400, `${field} is required`);
}

function asObject(value: unknown): Record<string, unknown> {
  return requiredRecord(value, "object input", (message) => new ProviderRequestError(400, message));
}

export const triggers: readonly (IntegrationDefinition | PollDefinition)[] = [outlookMessageReceived];

async function listAttachments(input: Record<string, unknown>, context: OutlookRuntimeDeps) {
  const messageId = encodeNonDotPathSegment(requiredInputString(input.messageId, "messageId"));
  const collection = `me/messages/${messageId}/attachments`;
  const nextLink = optionalString(input.nextLink);
  const payload = await microsoftGraphJson<{ "value"?: unknown[]; "@odata.nextLink"?: unknown }>(
    nextLink ?? collection,
    {
      ...graphRequestOptions(context),
      allowNextLink: collectionNextLink(collection, `me/messages('${messageId}')/attachments`),
      query: nextLink
        ? undefined
        : {
            $select: "id,name,contentType,size,isInline,lastModifiedDateTime,microsoft.graph.fileAttachment/contentId",
          },
    },
  );
  if (!Array.isArray(payload?.value)) throw new ProviderRequestError(502, "Missing Outlook attachment list");
  return {
    attachments: payload.value.map((item) => {
      const { contentBytes: _bytes, ...metadata } = requiredResponseRecord(item, "Outlook attachment");
      return metadata;
    }),
    nextLink: optionalString(payload["@odata.nextLink"]) ?? null,
  };
}

async function downloadAttachment(input: Record<string, unknown>, context: OutlookRuntimeDeps) {
  const messageId = requiredInputString(input.messageId, "messageId");
  const attachmentId = requiredInputString(input.attachmentId, "attachmentId");
  const name = optionalString(input.filename)?.trim() || "outlook-attachment";
  const store = context.transitFiles;
  if (!store) throw new ProviderRequestError(503, "Outlook downloads require transit storage.");
  return runProviderRequest({ label: "Outlook attachment", signal: context.signal }, async (signal) => {
    const response = await microsoftGraphRequest(
      `me/messages/${encodeNonDotPathSegment(messageId)}/attachments/${encodeNonDotPathSegment(attachmentId)}/$value`,
      { ...graphRequestOptions(context), signal },
    );
    const mimeType = response.headers.get("content-type") ?? "application/octet-stream";
    const { fileId, sizeBytes, downloadUrl } = await storeResponseInTransit(response, store, {
      name,
      mimeType,
      fieldName: "Outlook attachment",
      signal,
      createError: (message) => new ProviderRequestError(413, message),
    });
    return { messageId, attachmentId, file: { fileId, name, mimeType, sizeBytes, downloadUrl } };
  });
}
