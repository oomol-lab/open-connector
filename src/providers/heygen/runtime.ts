import type { TransitFileWriter } from "../../core/types.ts";
import type { ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { StreamingMultipartBody } from "../provider-files.ts";

import { optionalRecord, optionalString } from "../../core/cast.ts";
import { arrayPayload } from "../http-json-runtime.ts";
import { createStreamingMultipartBody, createUploadRequestInit, withUploadSource } from "../provider-files.ts";
import {
  encodeNonDotPathSegment,
  ProviderRequestError,
  requiredInputString,
  requiredResponseRecord,
  requiredResponseString,
  runProviderRequest,
  readProviderJsonBody,
  readProviderErrorBody,
  providerFetch,
} from "../provider-runtime.ts";
const heygenApiBaseUrl = "https://api.heygen.com";
interface HeygenAuth {
  apiBaseUrl: string;
  headerName: "Authorization" | "X-Api-Key";
  headerValue: string;
}

export interface HeygenActionContext {
  auth: HeygenAuth;
  fetcher: typeof fetch;
  transitFiles?: TransitFileWriter;
  signal?: AbortSignal;
}

export async function validateHeygenCredential(
  auth: HeygenAuth,
  options: { fetcher: typeof fetch; signal?: AbortSignal },
): Promise<{
  profile: { accountId: string; displayName: string };
  metadata: Record<string, unknown>;
}> {
  const validationEndpoint = "/v3/users/me";
  const data = await detail({ ...options, auth }, validationEndpoint, { validate: true });
  const label = optionalString(data.email) ?? optionalString(data.username) ?? optionalString(data.name) ?? "HeyGen";
  return {
    profile: {
      accountId:
        optionalString(data.email) ??
        optionalString(data.username) ??
        (auth.headerName === "Authorization" ? "oauth2" : "api_key"),
      displayName: label,
    },
    metadata: {
      apiBaseUrl: auth.apiBaseUrl,
      authHeaderName: auth.headerName,
      validationEndpoint,
    },
  };
}

export function createHeygenApiKeyAuth(apiKey: string): HeygenAuth {
  return {
    apiBaseUrl: heygenApiBaseUrl,
    headerName: "X-Api-Key",
    headerValue: apiKey,
  };
}

export function createHeygenOAuthAuth(accessToken: string, tokenType: string): HeygenAuth {
  return {
    apiBaseUrl: heygenApiBaseUrl,
    headerName: "Authorization",
    headerValue: `${tokenType} ${accessToken}`,
  };
}

type Fields = Record<string, unknown>;
function resource(collection: string, id: unknown) {
  return `/v3/${collection}/${encodeNonDotPathSegment(requiredInputString(id, "id"))}`;
}
export const heygenActionHandlers: ProviderActionHandlers<"heygen", ProviderRuntimeHandler<HeygenActionContext>> = {
  async get_current_user(_input, context) {
    return detail(context, "/v3/users/me");
  },
  async list_avatar_groups(input, context) {
    return list(context, "/v3/avatars", input);
  },
  async get_avatar_group(input, context) {
    return detail(context, resource("avatars", input.group_id));
  },
  async list_avatar_looks(input, context) {
    return list(context, "/v3/avatars/looks", input);
  },
  async get_avatar_look(input, context) {
    return detail(context, resource("avatars/looks", input.look_id));
  },
  async list_voices(input, context) {
    return list(context, "/v3/models/audio/voices", input);
  },
  async list_templates(input, context) {
    return list(context, "/v3/templates", input);
  },
  async get_template(input, context) {
    return detail(context, resource("templates", input.template_id));
  },
  async generate_video(input, context) {
    const { idempotency_key, ...body } = input;
    const key = optionalString(idempotency_key);
    const data = await detail(context, "/v3/videos", { method: "POST", body, key });
    return { ...data, video_id: requiredResponseString(data.video_id, "video_id") };
  },
  async generate_template_video(input, context) {
    const { idempotency_key, ...body } = input;
    const key = optionalString(idempotency_key);
    const { template_id, ...options } = body;
    const data = await detail(context, resource("templates", template_id), {
      method: "POST",
      body: options,
      key,
    });
    return { ...data, video_id: requiredResponseString(data.id, "id") };
  },
  async get_video_status(input, context) {
    const data = await detail(context, resource("videos", input.video_id));
    return { ...data, status: requiredResponseString(data.status, "status") };
  },
  async list_videos(input, context) {
    return list(context, "/v3/videos", input);
  },
  async delete_video(input, context) {
    return detail(context, resource("videos", input.video_id), { method: "DELETE" });
  },
  async create_folder(input, context) {
    const { idempotency_key, ...body } = input;
    const key = optionalString(idempotency_key);
    return detail(context, "/v3/folders", { method: "POST", body, key });
  },
  async get_folder(input, context) {
    return detail(context, resource("folders", input.folder_id));
  },
  async list_assets(input, context) {
    const username =
      input.username ?? requiredResponseString((await detail(context, "/v3/users/me")).username, "username");
    return list(context, "/v3/assets", { ...input, username });
  },
  async get_asset(input, context) {
    return detail(context, resource("assets", input.asset_id));
  },
  async delete_asset(input, context) {
    return detail(context, resource("assets", input.asset_id), { method: "DELETE" });
  },
  async upload_asset(input, context) {
    const url = requiredInputString(input.file_url, "file_url");
    return withUploadSource(
      { url, fieldName: "file_url", maximumBytes: 50 * 1024 * 1024 },
      { ...context, fetcher: providerFetch },
      async (source) => {
        const multipart = createStreamingMultipartBody({
          name: "file",
          fileName: optionalString(input.filename) || new URL(url).pathname.split("/").pop() || "upload",
          contentType: optionalString(input.mime_type) ?? source.contentType ?? "application/octet-stream",
          body: source.body,
          openBody: source.openBody,
          size: source.size,
        });
        const data = await detail(context, "/v3/assets", {
          method: "POST",
          multipart,
          key: optionalString(input.idempotency_key),
        });
        return { ...data, asset_id: requiredResponseString(data.asset_id, "asset_id") };
      },
    );
  },
};
async function list(context: HeygenActionContext, path: string, query: Fields) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value != null) params.set(name, String(value));
  const page = await request(context, path, { query: params });
  return { ...page, data: arrayPayload(page.data, "HeyGen data") };
}
async function detail(context: HeygenActionContext, path: string, options: RequestOptions = {}) {
  const envelope = await request(context, path, options);
  return requiredResponseRecord(envelope.data, "HeyGen data");
}
interface RequestOptions {
  method?: "POST" | "DELETE";
  query?: URLSearchParams;
  body?: Fields;
  multipart?: StreamingMultipartBody;
  key?: string;
  validate?: boolean;
}
function request(context: HeygenActionContext, path: string, options: RequestOptions) {
  const url = new URL(path, context.auth.apiBaseUrl);
  if (options.query) url.search = options.query.toString();
  const headers = new Headers({ [context.auth.headerName]: context.auth.headerValue, accept: "application/json" });
  if (options.key) headers.set("Idempotency-Key", options.key);
  const { body, multipart } = options;
  if (body) headers.set("content-type", "application/json");
  if (multipart) headers.set("content-type", multipart.contentType);
  return runProviderRequest(
    { label: "HeyGen", signal: context.signal, timeoutMs: multipart ? 300_000 : undefined },
    async (signal) => {
      const init: RequestInit = { method: options.method ?? "GET", headers, signal, redirect: "manual" };
      const response = await context.fetcher(
        url,
        multipart
          ? createUploadRequestInit(init, await multipart.openBody(), multipart.contentLength)
          : { ...init, body: JSON.stringify(body) },
      );
      const payload = response.ok
        ? await readProviderJsonBody(response, {
            emptyBody: null,
            invalidJsonMessage: "Invalid HeyGen JSON response",
            invalidJsonStatus: 502,
          })
        : await readProviderErrorBody(response, "HeyGen", signal);
      const root = optionalRecord(payload);
      const error = optionalRecord(root?.error);
      if (!response.ok || error) {
        const message =
          optionalString(error?.message) ??
          optionalString(root?.error) ??
          optionalString(root?.message) ??
          optionalString(payload) ??
          `HeyGen request failed with HTTP ${response.status}`;
        if (response.status === 401 && error?.code === "unauthorized")
          throw new ProviderRequestError(
            options.validate ? 400 : 401,
            message,
            payload,
            options.validate ? "invalid_input" : "authorization_failed",
          );
        if (response.status === 429) throw new ProviderRequestError(429, message, payload, "rate_limited");
        if ([400, 404, 422].includes(response.status))
          throw new ProviderRequestError(400, message, payload, "invalid_input");
        throw new ProviderRequestError(
          response.status >= 400 ? response.status : 502,
          message,
          payload,
          "provider_error",
        );
      }
      return requiredResponseRecord(payload, "HeyGen response");
    },
  );
}
