import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "ainestra", displayName: "Ainestra Cloud", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const errorResponse = (status: number, message: string, headers?: Record<string, string>) =>
  Response.json({ error: { message, type: "api_error" } }, { status, headers });

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("ainestra", () => {
  it("validates the API key against GET /v1/models and maps 401/403 to connection field errors", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.ainestracloud.com/v1/models");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ object: "list", data: [{ id: "deepseek-v4-pro" }] });
    });

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/v1/models" },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad-key", values: {} },
        { fetcher: async () => errorResponse(401, "Invalid API key") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid API key" });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "restricted-key", values: {} },
        { fetcher: async () => errorResponse(403, "Key forbidden") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Key forbidden" });
  });

  it("sends canonical video estimate and async submit payloads with explicit headers only when supplied", async () => {
    const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: url.toString(),
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({ id: "vid_123", status: "queued" });
    });

    await expect(
      executors["ainestra.estimate_video_cost"]!({ model: "kling-v3-pro", seconds: 5, resolution: "720p" }, context),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      executors["ainestra.submit_video_generation"]!(
        {
          model: "seedance-2.0-mini-720p",
          prompt: "A paper lantern drifting over calm water at dusk",
          seconds: 5,
          image_url: "https://cdn.example.com/frame.png",
          max_cost_usd: 2.5,
          idempotency_key: "vid-req-001",
        },
        context,
      ),
    ).resolves.toEqual({ ok: true, output: { id: "vid_123", status: "queued" } });

    await expect(
      executors["ainestra.submit_image_generation"]!(
        { model: "gpt-image-2.6-sunburst", prompt: "Minimalist studio ceramic lamp" },
        context,
      ),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      executors["ainestra.submit_music_generation"]!(
        {
          model: "flowmusic-v1",
          prompt: "Warm lo-fi piano",
          instrumental: true,
          style: "lo-fi jazz hop, 84 bpm",
          title: "Rainy Cafe",
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      executors["ainestra.submit_3d_generation"]!(
        {
          model: "tripo-h-v3.1-image-to-3d",
          images: ["https://cdn.example.com/ref-front.png"],
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: true });

    expect(calls[0]!.url).toBe("https://api.ainestracloud.com/v1/videos/estimate");
    expect(calls[0]!.body).toEqual({ model: "kling-v3-pro", seconds: 5, resolution: "720p" });

    expect(calls[1]!.url).toBe("https://api.ainestracloud.com/v1/videos");
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer test-key");
    expect(calls[1]!.headers.get("idempotency-key")).toBe("vid-req-001");
    expect(calls[1]!.headers.get("x-max-cost")).toBe("2.5");
    expect(calls[1]!.body).toEqual({
      model: "seedance-2.0-mini-720p",
      prompt: "A paper lantern drifting over calm water at dusk",
      seconds: 5,
      aspect_ratio: "16:9",
      image_url: "https://cdn.example.com/frame.png",
    });

    // Omitting idempotency_key must not synthesize a fresh per-call UUID that breaks caller retries.
    expect(calls[2]!.url).toBe("https://api.ainestracloud.com/v1/images/generations/async");
    expect(calls[2]!.headers.get("idempotency-key")).toBeNull();
    expect(calls[2]!.body).toEqual({
      model: "gpt-image-2.6-sunburst",
      prompt: "Minimalist studio ceramic lamp",
      size: "2048x2048",
    });

    expect(calls[3]!.url).toBe("https://api.ainestracloud.com/v1/music/generations");
    expect(calls[3]!.body).toEqual({
      model: "flowmusic-v1",
      prompt: "Warm lo-fi piano",
      instrumental: true,
      style: "lo-fi jazz hop, 84 bpm",
      title: "Rainy Cafe",
    });

    expect(calls[4]!.url).toBe("https://api.ainestracloud.com/v1/3d/generations");
    expect(calls[4]!.body).toEqual({
      model: "tripo-h-v3.1-image-to-3d",
      images: ["https://cdn.example.com/ref-front.png"],
    });
  });

  it("rejects non-HTTPS or credentialed image URLs and empty 3D inputs before calling the network", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    await expect(
      executors["ainestra.submit_video_generation"]!(
        {
          model: "kling-v3-pro",
          prompt: "Camera pans across mountains",
          image_url: "http://insecure.example.com/frame.png",
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });

    await expect(
      executors["ainestra.submit_3d_generation"]!(
        {
          model: "tripo-h-v3.1-image-to-3d",
          images: ["https://user:pass@cdn.example.com/ref.png"],
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });

    await expect(
      executors["ainestra.submit_3d_generation"]!(
        {
          model: "tripo-h-v3.1-image-to-3d",
          images: ["https://127.0.0.1/ref.png"],
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });

    await expect(
      executors["ainestra.submit_video_generation"]!(
        {
          model: "kling-v3-pro",
          prompt: "Camera pans across mountains",
          image_url: "https://169.254.169.254/latest/meta-data/",
        },
        context,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });

    await expect(
      executors["ainestra.submit_3d_generation"]!({ model: "tripo-h-v3.1-text-to-3d" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });

    expect(fetcher).not.toHaveBeenCalled();
  });

  it("blocks path traversal in task_id and routes each modality to its task polling endpoint", async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL) => {
      seenUrls.push(String(url));
      return Response.json({ id: "task_42", status: "completed" });
    });

    await expect(executors["ainestra.get_video_task"]!({ task_id: "../admin" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(seenUrls).toEqual([]);

    await expect(executors["ainestra.get_video_task"]!({ task_id: "task_42" }, context)).resolves.toMatchObject({
      ok: true,
    });
    await expect(executors["ainestra.get_image_task"]!({ task_id: "task_42" }, context)).resolves.toMatchObject({
      ok: true,
    });
    await expect(executors["ainestra.get_music_task"]!({ task_id: "task_42" }, context)).resolves.toMatchObject({
      ok: true,
    });
    await expect(executors["ainestra.get_3d_task"]!({ task_id: "task_42" }, context)).resolves.toMatchObject({
      ok: true,
    });

    expect(seenUrls).toEqual([
      "https://api.ainestracloud.com/v1/videos/task_42",
      "https://api.ainestracloud.com/v1/images/tasks/task_42",
      "https://api.ainestracloud.com/v1/music/tasks/task_42",
      "https://api.ainestracloud.com/v1/3d/tasks/task_42",
    ]);
  });

  it("maps HTTP 401, 402, 403, 429 Retry-After, and cross-origin redirects safely", async () => {
    vi.stubGlobal("fetch", async () => errorResponse(401, "Expired key"));
    await expect(executors["ainestra.list_video_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Expired key" },
    });

    vi.stubGlobal("fetch", async () => errorResponse(402, "Insufficient balance"));
    await expect(
      executors["ainestra.estimate_video_cost"]!({ model: "kling-v3-pro", seconds: 5 }, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "insufficient_credit", message: "Insufficient balance" },
    });

    vi.stubGlobal("fetch", async () => errorResponse(403, "Key lacks video scope"));
    await expect(executors["ainestra.list_video_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "Key lacks video scope" },
    });

    vi.stubGlobal("fetch", async () => errorResponse(429, "Rate limited", { "retry-after": "12" }));
    await expect(executors["ainestra.list_video_models"]!({}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 12 } } },
    });

    const redirectFetcher = vi.fn(
      async () => new Response(null, { status: 307, headers: { location: "https://attacker.example/v1/videos" } }),
    );
    vi.stubGlobal("fetch", redirectFetcher);
    await expect(
      executors["ainestra.submit_music_generation"]!({ model: "suno-v6", prompt: "ambient piano" }, context),
    ).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });
    expect(redirectFetcher).toHaveBeenCalledOnce();
  });
});
