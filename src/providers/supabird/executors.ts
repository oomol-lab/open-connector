import type { CredentialValidators, ProviderExecutors } from "../../core/types.ts";
import type { ProviderRequestPhase } from "../http-json-runtime.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers } from "../provider-executors.ts";

import { compactObject, looseArray, optionalRecord, optionalString } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import {
  ProviderRequestError,
  providerInputError,
  providerUserAgent,
  readProviderJsonBody,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  setSearchParams,
  withRetryAfterSeconds,
} from "../provider-runtime.ts";

const service = "supabird";
const apiBaseUrl = "https://api.supabird.io/v1";

interface SupaBirdRequest {
  path: string;
  method?: "GET" | "POST" | "DELETE";
  query?: Record<string, string | undefined>;
  body?: Record<string, unknown>;
  phase?: ProviderRequestPhase;
}

type SupaBirdActionHandler = (input: Record<string, unknown>, context: ApiKeyProviderContext) => Promise<unknown>;

function requestSupaBird(context: ApiKeyProviderContext, input: SupaBirdRequest): Promise<Record<string, unknown>> {
  return runProviderRequest({ signal: context.signal, label: "SupaBird" }, async (signal) => {
    const url = new URL(`${apiBaseUrl}${input.path}`);
    setSearchParams(url, input.query ?? {});
    const headers = new Headers({
      "accept": "application/json",
      "authorization": `Bearer ${context.apiKey}`,
      "user-agent": providerUserAgent,
    });
    if (input.body) headers.set("content-type", "application/json");
    const response = await context.fetcher(url, {
      method: input.method ?? "GET",
      headers,
      body: input.body ? JSON.stringify(input.body) : undefined,
      // Fixed API origin; a redirect must never replay the key or a write.
      redirect: "manual",
      signal,
    });
    const payload = await readProviderJsonBody(response, {
      emptyBody: null,
      invalidJsonMessage: "SupaBird returned invalid JSON",
      invalidJsonFallback: response.ok ? undefined : (text) => text,
    });
    if (!response.ok) {
      throw supaBirdError(response, payload, input.phase ?? "execute");
    }
    return requiredResponseRecord(payload, "SupaBird response");
  });
}

/** SupaBird errors are `{ error: <code>, message }`, plus the social sets when one has to be picked. */
function supaBirdError(response: Response, payload: unknown, phase: ProviderRequestPhase): ProviderRequestError {
  const body = optionalRecord(payload);
  const code = optionalString(body?.error);
  let message = optionalString(body?.message) ?? `SupaBird request failed with HTTP ${response.status}`;
  if (code === "plan_required") {
    message +=
      " SupaBird is a paid app with a free trial; API calls need a Pro or trial account (https://supabird.io).";
  }
  if (code === "social_set_required") {
    const names = looseArray(body?.social_sets)
      .map((set) => optionalString(optionalRecord(set)?.name) ?? optionalString(set))
      .filter(Boolean);
    message += names.length > 0 ? ` Pass social_set, one of: ${names.join(", ")}.` : " Pass social_set.";
  }
  // A key that fails while it is being connected is a form error, not a reason to reconnect.
  const refusedKey = response.status === 401 || response.status === 403;
  const status = phase === "validate" && refusedKey ? 400 : response.status;
  return new ProviderRequestError(status, message, withRetryAfterSeconds(response, payload));
}

/**
 * Send a write. SupaBird has no idempotency key, so after a timeout or a server error the caller is told that it may
 * have gone through, and where to look before repeating it.
 */
async function sendWrite(
  context: ApiKeyProviderContext,
  input: SupaBirdRequest,
  checkAction: string,
  outcome = "saved",
): Promise<Record<string, unknown>> {
  try {
    return await requestSupaBird(context, input);
  } catch (error) {
    if (!(error instanceof ProviderRequestError) || error.status < 500) {
      throw error;
    }
    throw new ProviderRequestError(
      error.status,
      `${error.message} (SupaBird may still have ${outcome} it; check ${checkAction} before sending it again)`,
      error.details,
      error.code,
    );
  }
}

/** The body of a new post or draft: the schema-validated input, with the text-or-thread and media rules applied. */
function postBody(input: Record<string, unknown>): Record<string, unknown> {
  if ((input.text === undefined) === (input.thread === undefined)) {
    throw providerInputError("Give either text or thread");
  }
  return compactObject(input);
}

/** Exactly one publishing time, so that a call without one can never publish at once. */
function requireTime(input: Record<string, unknown>): void {
  if ((input.scheduled_at === undefined) === (input.next_slot === undefined)) {
    throw providerInputError("Give either scheduled_at or next_slot");
  }
}

/** TikTok settings are the user's own choice, so a TikTok post without them is sent back to ask for them. */
function requireTikTokSettings(input: Record<string, unknown>): void {
  if (looseArray(input.networks).includes("tiktok") && input.tiktok === undefined) {
    throw providerInputError("Posting to TikTok needs tiktok: ask the user for privacy and music_consent");
  }
}

function postPath(value: unknown): string {
  const id = requiredInputString(value, "id");
  if (id === "." || id === "..") {
    throw providerInputError("id must be a SupaBird post ID");
  }
  return `/posts/${encodePathSegment(id)}`;
}

function listPosts(path: string): SupaBirdActionHandler {
  return (input, context) =>
    requestSupaBird(context, {
      path,
      query: {
        social_set: optionalString(input.social_set),
        limit: input.limit === undefined ? undefined : String(input.limit),
        cursor: optionalString(input.cursor),
      },
    });
}

const supaBirdActionHandlers: ProviderActionHandlers<typeof service, SupaBirdActionHandler> = {
  get_account(_input, context) {
    return requestSupaBird(context, { path: "/me" });
  },
  list_social_sets(_input, context) {
    return requestSupaBird(context, { path: "/social-sets" });
  },
  list_scheduled_posts: listPosts("/posts/scheduled"),
  list_published_posts: listPosts("/posts/published"),
  list_drafts: listPosts("/drafts"),
  get_post(input, context) {
    return requestSupaBird(context, { path: postPath(input.id) });
  },
  create_draft(input, context) {
    return sendWrite(context, { method: "POST", path: "/drafts", body: postBody(input) }, "list_drafts");
  },
  schedule_post(input, context) {
    requireTime(input);
    requireTikTokSettings(input);
    return sendWrite(context, { method: "POST", path: "/posts", body: postBody(input) }, "list_scheduled_posts");
  },
  schedule_draft(input, context) {
    requireTime(input);
    requireTikTokSettings(input);
    const { id, ...body } = input;
    return sendWrite(
      context,
      { method: "POST", path: `${postPath(id)}/schedule`, body: compactObject(body) },
      "list_scheduled_posts",
    );
  },
  unschedule_post(input, context) {
    return sendWrite(context, { method: "DELETE", path: postPath(input.id) }, "get_post", "cancelled");
  },
  get_job(input, context) {
    const jobId = requiredInputString(input.job_id, "job_id");
    if (!/^[\w-]+$/u.test(jobId)) {
      throw providerInputError("job_id must be the ID that SupaBird returned");
    }
    return requestSupaBird(context, { path: `/jobs/${jobId}` });
  },
};

export const executors: ProviderExecutors = defineApiKeyProviderExecutors(service, supaBirdActionHandlers, {
  skipDnsValidation: true,
});

export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher, signal }) {
    const account = await requestSupaBird(
      { apiKey: input.apiKey, fetcher, signal },
      { path: "/me", phase: "validate" },
    );
    const name = optionalString(account.name) ?? optionalString(account.x_username);
    return {
      profile: name ? { displayName: name } : undefined,
      metadata: { validationEndpoint: "/v1/me" },
    };
  },
};
