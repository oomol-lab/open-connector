import type { CredentialValidationResult } from "../../core/types.ts";
import type { ApiKeyProviderContext, ProviderActionHandlers, ProviderRuntimeHandler } from "../provider-executors.ts";
import type { GeminiOmniFlashSubmitInput } from "./contract.ts";

import { compactObject } from "../../core/cast.ts";
import { encodePathSegment } from "../../core/request.ts";
import {
  ProviderRequestError,
  providerInputError,
  requiredInputString,
  requiredResponseString,
  runProviderRequest,
} from "../provider-runtime.ts";
import { collectGeminiOmniFlashSubmitIssues, resolveGeminiOmniFlashMode } from "./contract.ts";
import { readOmniInteractionResult } from "./interaction.ts";
import { prepareOmniMedia } from "./media.ts";
import { readOmniResponse } from "./response.ts";
export const geminiOmniFlashApiBaseUrl = "https://generativelanguage.googleapis.com/v1beta";
const geminiOmniFlashModel = "gemini-omni-1.2-flash";
function buildGeminiOmniFlashSubmitRequest(raw: Record<string, unknown>) {
  const input = raw as GeminiOmniFlashSubmitInput;
  const issues = collectGeminiOmniFlashSubmitIssues(input);
  if (issues.length) throw providerInputError(issues[0]!.message);
  const mode = resolveGeminiOmniFlashMode(input)!;
  const content: Array<Record<string, unknown>> = [];
  for (const uri of [input.imageUrl, input.endImageUrl, ...(input.imageUrls ?? [])]) {
    if (uri) content.push({ type: "image", uri });
  }
  for (const uri of [input.videoUrl, ...(input.referenceVideoUrls ?? [])]) {
    if (uri) content.push({ type: "video", uri });
  }
  content.push({ type: "text", text: input.prompt!.trim() });
  return {
    endpoint: "/v1beta/interactions",
    body: {
      model: geminiOmniFlashModel,
      input: content,
      generation_config: { video_config: { task: mode } },
      response_format: compactObject({
        type: "video",
        delivery: "uri",
        resolution: input.resolution ?? "720p",
        aspect_ratio: mode === "edit" || mode === "extend" ? undefined : (input.aspectRatio ?? "16:9"),
        duration: mode === "edit" ? undefined : `${input.duration ?? 10}s`,
      }),
      background: true,
      store: true,
    },
  };
}

async function requestOmni(
  context: ApiKeyProviderContext,
  endpoint: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return runProviderRequest({ label: "Gemini Omni Flash", signal: context.signal }, async (signal) =>
    readOmniResponse(
      await context.fetcher(`https://generativelanguage.googleapis.com${endpoint}`, {
        method: body ? "POST" : "GET",
        headers: { "x-goog-api-key": context.apiKey, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      }),
    ),
  );
}
export async function validateGeminiOmniFlashCredential(
  apiKey: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<CredentialValidationResult> {
  await requestOmni({ apiKey, fetcher, signal }, "/v1beta/models?pageSize=1");
  return {
    profile: { accountId: "gemini_omni_flash:api_key", displayName: "Google Gemini API Key" },
    metadata: { apiBaseUrl: geminiOmniFlashApiBaseUrl },
  };
}
export const geminiOmniFlashActionHandlers: ProviderActionHandlers<
  "gemini_omni_flash",
  ProviderRuntimeHandler<ApiKeyProviderContext>
> = {
  async submit_video_generation(input, context) {
    if (!context.transitFiles)
      throw new ProviderRequestError(503, "Gemini Omni video actions require transit file storage");
    const request = buildGeminiOmniFlashSubmitRequest(input);
    request.body.input = await prepareOmniMedia(request.body.input, context);
    const interaction = await requestOmni(context, request.endpoint, request.body);
    return { taskId: requiredResponseString(interaction.id, "interaction.id") };
  },
  async get_video_generation(input, context) {
    if (!context.transitFiles)
      throw new ProviderRequestError(503, "Gemini Omni video actions require transit file storage");
    const taskId = requiredInputString(input.taskId, "taskId");
    return runProviderRequest(
      { label: "Gemini Omni result", timeoutMs: 120_000, signal: context.signal },
      async (signal) => {
        const response = await context.fetcher(
          `https://generativelanguage.googleapis.com/v1beta/interactions/${encodePathSegment(taskId)}`,
          {
            headers: { "x-goog-api-key": context.apiKey },
            signal,
          },
        );
        return readOmniInteractionResult(taskId, response, { ...context, signal });
      },
    );
  },
};
