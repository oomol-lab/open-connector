import type { CredentialValidators, ProviderExecutors, ProviderProxyExecutor } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderRuntimeHandler } from "../provider-executors.ts";

import { optionalRawString, optionalRecord } from "../../core/cast.ts";
import { defineApiKeyProviderExecutors } from "../provider-executors.ts";
import { defineProviderProxy } from "../provider-proxy.ts";
import { ProviderRequestError, requiredResponseRecord, runProviderRequest } from "../provider-runtime.ts";
const baseUrl = "https://app.gpt-trainer.com/api/v1";
const defaultHeaders = { "content-type": "application/json" };
function encodeId(value: string) {
  if (value === "." || value === "..")
    throw new ProviderRequestError(400, "Invalid GPT-trainer resource UUID", undefined, "invalid_input");
  return encodeURIComponent(value);
}
function requireList(value: unknown) {
  if (!Array.isArray(value))
    throw new ProviderRequestError(502, "GPT-trainer returned an invalid list", undefined, "provider_error");
  return value;
}
async function request(
  endpoint: string,
  method: string,
  body: Record<string, unknown> | undefined,
  apiKey: string,
  fetcher: typeof fetch,
  text = false,
  timeoutMs?: number,
) {
  return runProviderRequest({ label: "GPT-trainer", timeoutMs }, async (signal) => {
    const response = await fetcher(`${baseUrl}${endpoint}`, {
      method,
      headers: { ...defaultHeaders, Authorization: `Bearer ${apiKey}` },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const rawText = await response.text();
    if (response.ok && text) return rawText;
    let raw: unknown;
    try {
      raw = JSON.parse(rawText);
    } catch {
      if (response.ok)
        throw new ProviderRequestError(502, "GPT-trainer returned invalid JSON", undefined, "provider_error");
    }
    if (!response.ok) {
      const error = optionalRecord(raw);
      const detail =
        optionalRawString(error?.message) ?? optionalRawString(error?.detail) ?? optionalRawString(error?.error);
      const message =
        detail ??
        (raw === undefined && rawText.trim()
          ? rawText.slice(0, 1000)
          : `GPT-trainer request failed (HTTP ${response.status})`);
      throw new ProviderRequestError(
        response.status,
        message.replaceAll(apiKey, "[REDACTED]"),
        undefined,
        response.status === 429 ? "rate_limited" : "provider_error",
      );
    }
    return raw;
  });
}
const handlers: Record<string, ProviderRuntimeHandler<ApiKeyProviderContext>> = {
  list_chatbots: async (data, { apiKey, fetcher }) => {
    return {
      chatbots: requireList(await request("/chatbots", "GET", undefined, apiKey, fetcher)),
    };
  },
  get_chatbot: async (data, { apiKey, fetcher }) => {
    const chatbotPath = data.chatbot_uuid === undefined ? "" : `/chatbot/${encodeId(data.chatbot_uuid as string)}`;
    return requiredResponseRecord(await request(chatbotPath, "GET", undefined, apiKey, fetcher), "GPT-trainer");
  },
  create_session: async (data, { apiKey, fetcher }) => {
    const chatbotPath = data.chatbot_uuid === undefined ? "" : `/chatbot/${encodeId(data.chatbot_uuid as string)}`;
    return requiredResponseRecord(
      await request(
        `${chatbotPath}/session/create`,
        "POST",
        { initial_variables: data.initial_variables },
        apiKey,
        fetcher,
      ),
      "GPT-trainer",
    );
  },
  list_sessions: async (data, { apiKey, fetcher }) => {
    const chatbotPath = data.chatbot_uuid === undefined ? "" : `/chatbot/${encodeId(data.chatbot_uuid as string)}`;
    {
      const query = new URLSearchParams();
      for (const name of ["start_timestamp", "end_timestamp"]) {
        if (data[name] !== undefined) query.set(name, new Date(data[name] as string).toISOString());
      }
      return {
        sessions: requireList(
          await request(`${chatbotPath}/sessions${query.size ? `?${query}` : ""}`, "GET", undefined, apiKey, fetcher),
        ),
      };
    }
  },
  get_session: async (data, { apiKey, fetcher }) => {
    const sessionPath = data.session_uuid === undefined ? "" : `/session/${encodeId(data.session_uuid as string)}`;
    return requiredResponseRecord(await request(sessionPath, "GET", undefined, apiKey, fetcher), "GPT-trainer");
  },
  delete_session: async (data, { apiKey, fetcher }) => {
    const sessionPath = data.session_uuid === undefined ? "" : `/session/${encodeId(data.session_uuid as string)}`;
    return requiredResponseRecord(
      await request(`${sessionPath}/delete`, "POST", undefined, apiKey, fetcher),
      "GPT-trainer",
    );
  },
  send_message: async (data, { apiKey, fetcher }) => {
    const sessionPath = data.session_uuid === undefined ? "" : `/session/${encodeId(data.session_uuid as string)}`;
    return {
      text: await request(
        `${sessionPath}/message/stream`,
        "POST",
        { query: data.query },
        apiKey,
        fetcher,
        true,
        120000,
      ),
    };
  },
  list_messages: async (data, { apiKey, fetcher }) => {
    const sessionPath = data.session_uuid === undefined ? "" : `/session/${encodeId(data.session_uuid as string)}`;
    return {
      messages: requireList(await request(`${sessionPath}/messages`, "GET", undefined, apiKey, fetcher)),
    };
  },
  get_session_history: async (data, { apiKey, fetcher }) => {
    const sessionPath = data.session_uuid === undefined ? "" : `/session/${encodeId(data.session_uuid as string)}`;
    return {
      text: await request(`${sessionPath}/messages/plain-text`, "GET", undefined, apiKey, fetcher, true),
    };
  },
};
export const credentialValidators: CredentialValidators = {
  async apiKey(input, { fetcher }) {
    const result = await request("/chatbots", "GET", undefined, input.apiKey, fetcher);
    requireList(result);
    return {
      profile: { displayName: "GPT-trainer API Key" },
      grantedScopes: [],
      metadata: { apiBaseUrl: baseUrl, validationEndpoint: "/chatbots" },
    };
  },
};
export const executors: ProviderExecutors = defineApiKeyProviderExecutors("gpt_trainer", handlers, {
  skipDnsValidation: true,
});
export const proxy: ProviderProxyExecutor = defineProviderProxy({
  service: "gpt_trainer",
  baseUrl: "https://app.gpt-trainer.com/api/v1",
  defaultHeaders: { "content-type": "application/json" },
  auth: { type: "api_key_authorization", prefix: "Bearer " },
  skipDnsValidation: true,
});
