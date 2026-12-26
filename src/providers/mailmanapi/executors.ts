import type { QueryValue } from "../../core/request.ts";
import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { compactObject, optionalInteger, optionalRecord, optionalString } from "../../core/cast.ts";
import { objectPayload, requestJson } from "../http-json-runtime.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  readProviderErrorBody,
  requiredInputString,
  runProviderRequest,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "mailmanapi";
const mailmanapiBaseUrl = "https://mailmanapi.com/v1";

type MailmanapiHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

export const mailmanapiActionHandlers: ProviderActionHandlers<typeof service, MailmanapiHandler> = {
  create_letter(input, context) {
    const color = input.color === true;
    return createMail(input, context, {
      product: "letter",
      service: input.service,
      options: color ? { color } : undefined,
      document: compactObject({ text: input.text, html: input.html, pdf_url: input.pdf_url }),
    });
  },
  create_postcard(input, context) {
    return createMail(input, context, {
      product: "postcard",
      service: "first_class",
      options: { size: input.size },
      document: { front: { pdf_url: input.front_url }, back: { text: input.back_text } },
    });
  },
  get_mail(input, context) {
    return requestMailmanapi(context, { path: mailPath(input) });
  },
  async list_mail(input, context) {
    const payload = await requestMailmanapi(context, {
      path: "/mail",
      query: {
        limit: optionalInteger(input.limit),
        cursor: optionalString(input.cursor),
        updated_since: optionalString(input.updated_since),
      },
    });
    return { mail: payload.mail, next_cursor: payload.next_cursor ?? null };
  },
  cancel_mail(input, context) {
    return requestMailmanapi(context, { path: `${mailPath(input)}/cancel`, body: {} });
  },
  quote_mail(input, context) {
    const options = compactObject({ color: input.color, size: input.size });
    return requestMailmanapi(context, {
      path: "/quotes",
      body: compactObject({
        product: input.product,
        service: input.service ?? "first_class",
        pages: input.pages,
        options: Object.keys(options).length > 0 ? options : undefined,
      }),
    });
  },
  verify_address(input, context) {
    return requestMailmanapi(context, { path: "/addresses/verify", body: { address: input.address } });
  },
  get_balance(_input, context) {
    return requestMailmanapi(context, { path: "/balance" });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, mailmanapiActionHandlers);

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const payload = await requestMailmanapi(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/balance", phase: "validate" },
    );
    const email = optionalString(payload.account_email);
    const mode = optionalString(payload.mode);
    return {
      profile: {
        accountId: email ?? "api_key",
        displayName: email ? `${email} (${mode ?? "live"} key)` : "MailmanAPI API Key",
      },
      metadata: compactObject({ apiBaseUrl: mailmanapiBaseUrl, mode }),
    };
  },
};

function createMail(
  input: Record<string, unknown>,
  context: ApiKeyProviderContext,
  piece: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return requestMailmanapi(context, {
    path: "/mail",
    headers: { "idempotency-key": requiredInputString(input.idempotency_key, "idempotency_key") },
    body: compactObject({
      ...piece,
      to: input.to,
      from: input.from,
      reference: input.reference,
      send: input.send,
      max_total_cents: input.max_total_cents,
      hold_on_warning: input.hold_on_warning,
    }),
  });
}

function mailPath(input: Record<string, unknown>): string {
  return `/mail/${encodeURIComponent(requiredInputString(input.id, "id"))}`;
}

interface MailmanapiRequest {
  path: string;
  query?: Record<string, QueryValue>;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

async function requestMailmanapi(
  context: ApiKeyProviderContext,
  request: MailmanapiRequest,
): Promise<Record<string, unknown>> {
  const payload = await runProviderRequest({ label: "MailmanAPI", signal: context.signal }, (signal) =>
    requestJson({
      providerName: "MailmanAPI",
      baseUrl: mailmanapiBaseUrl,
      path: request.path,
      query: request.query,
      headers: { ...request.headers, authorization: `Bearer ${context.apiKey}` },
      body: request.body,
      phase: request.phase,
      fetcher: context.fetcher,
      signal,
      readError: readMailmanapiError,
    }),
  );
  return objectPayload(payload, "MailmanAPI");
}

/** Errors carry a message and a fix. A refused send also carries the saved draft, so its approval page stays reachable. */
async function readMailmanapiError(
  response: Response,
  phase: ProviderRequestPhase,
  signal?: AbortSignal,
): Promise<ProviderRequestError> {
  const payload = await readProviderErrorBody(response, "MailmanAPI", signal);
  const error = optionalRecord(optionalRecord(payload)?.error);
  const message =
    [optionalString(error?.message), optionalString(error?.fix)].filter(Boolean).join(" ") ||
    `MailmanAPI request failed with ${response.status}`;
  const code = optionalString(error?.code);
  if (code === "insufficient_balance" || code === "spending_cap_reached") {
    return new ProviderRequestError(402, message, payload, "insufficient_credit");
  }
  // The key is valid, but its owner has not allowed sending without a person: reconnecting would not help.
  if (code === "approval_required") {
    return new ProviderRequestError(400, message, payload);
  }
  if (phase === "validate" && (response.status === 401 || response.status === 403)) {
    return new ProviderRequestError(400, message, payload);
  }
  return new ProviderRequestError(response.status, message, withRetryAfterSeconds(response, payload));
}
