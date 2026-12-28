import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { validateActionInput } from "../../core/validation.ts";
import { flatkeyActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "flatkey", displayName: "Flatkey", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const order = { prompt: "A paper boat drifts down a rainy street", duration: 5, resolution: "720p" };
const errorResponse = (status: number, message: string, headers?: Record<string, string>) =>
  Response.json({ error: { message, type: "new_api_error", code: "" } }, { status, headers });
const refusedOrder = (status: number, code: string, message: string) =>
  Response.json({ code, message, data: null }, { status });
const orderSeedance = () => executors["flatkey.create_video"]!({ ...order, model: "seedance-2.0-mini" }, context);

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("flatkey", () => {
  it("validates the API key against the model list and reports a refused key as a connection error", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://router.flatkey.ai/v1/models");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ object: "list", data: [] });
    });
    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/v1/models" },
    });

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "wrong-key", values: {} },
        { fetcher: async () => errorResponse(401, "Invalid token") },
      ),
    ).rejects.toMatchObject({ status: 400, message: "Invalid token" });
  });

  it("puts frames and references where each model family reads them", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://router.flatkey.ai/v1/videos");
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "task_1", status: "queued" });
    });
    const create = (input: Record<string, unknown>) =>
      executors["flatkey.create_video"]!({ ...order, ...input }, context);

    await expect(
      create({
        model: "seedance-2.0-mini",
        ratio: "9:16",
        generate_audio: false,
        reference_image_urls: ["https://cdn.example.com/bottle.png"],
        reference_video_urls: ["https://cdn.example.com/walk.mp4"],
      }),
    ).resolves.toEqual({ ok: true, output: { id: "task_1", status: "queued" } });
    await create({
      model: "kling-4.0",
      first_frame_url: "https://cdn.example.com/first.png",
      last_frame_url: "https://cdn.example.com/last.png",
    });
    await create({ model: "grok-imagine-video", first_frame_url: "https://cdn.example.com/first.png" });
    await create({
      model: "grok-imagine-video",
      ratio: "16:9",
      reference_image_urls: ["https://cdn.example.com/bottle.png"],
    });

    expect(bodies).toEqual([
      {
        ...order,
        model: "seedance-2.0-mini",
        content: [
          { type: "text", text: order.prompt },
          {
            type: "image_url",
            image_url: { url: "https://cdn.example.com/bottle.png" },
            role: "reference_image",
          },
          { type: "video_url", video_url: { url: "https://cdn.example.com/walk.mp4" }, role: "reference_video" },
        ],
        ratio: "9:16",
        generate_audio: false,
      },
      {
        ...order,
        model: "kling-4.0",
        image: "https://cdn.example.com/first.png",
        metadata: { image_tail: "https://cdn.example.com/last.png" },
      },
      { ...order, model: "grok-imagine-video", image: "https://cdn.example.com/first.png" },
      {
        ...order,
        model: "grok-imagine-video",
        reference_images: [{ url: "https://cdn.example.com/bottle.png" }],
        aspect_ratio: "16:9",
      },
    ]);
  });

  it("refuses what a model cannot use and unsafe file addresses before anything is paid", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const file = "https://cdn.example.com/file.png";

    for (const input of [
      { model: "kling-4.0", reference_image_urls: [file] },
      { model: "kling-4.0", generate_audio: false },
      { model: "grok-imagine-video", first_frame_url: file, last_frame_url: file },
      { model: "grok-imagine-video", first_frame_url: file, reference_image_urls: [file] },
      { model: "MiniMax-H3", ratio: "16:9", first_frame_url: file, reference_image_urls: [file] },
      { model: "MiniMax-H3" },
      { model: "seedance-2.0-mini", first_frame_url: "http://cdn.example.com/file.png" },
      { model: "seedance-2.0-mini", first_frame_url: "https://user:pass@cdn.example.com/file.png" },
      { model: "seedance-2.0-mini", reference_image_urls: [file, "https://169.254.169.254/latest/meta-data/"] },
    ]) {
      await expect(executors["flatkey.create_video"]!({ ...order, ...input }, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
    await expect(executors["flatkey.get_video"]!({ task_id: "../models" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("takes a last frame only together with a first frame", () => {
    const createVideo = flatkeyActions.find((action) => action.name === "create_video")!;
    const input = { ...order, model: "seedance-2.0-mini", last_frame_url: "https://cdn.example.com/last.png" };

    expect(validateActionInput(createVideo, input).valid).toBe(false);
    expect(
      validateActionInput(createVideo, { ...input, first_frame_url: "https://cdn.example.com/first.png" }).valid,
    ).toBe(true);
  });

  it("filters the model list by type", async () => {
    const models = [
      { id: "seedance-2.0-mini", type: "video" },
      { id: "deepseek-v4-1-flash", type: "text" },
    ];
    vi.stubGlobal("fetch", async () => Response.json({ object: "list", data: models }));

    await expect(executors["flatkey.list_models"]!({ type: "video" }, context)).resolves.toEqual({
      ok: true,
      output: { data: [models[0]] },
    });
    await expect(executors["flatkey.list_models"]!({}, context)).resolves.toEqual({
      ok: true,
      output: { data: models },
    });
  });

  it("tells an empty balance from a refused key and never follows a redirect with a paid request", async () => {
    // The balance of the account and the spending limit of one key can both answer 403.
    for (const code of ["insufficient_user_quota", "pre_consume_token_quota_failed"]) {
      vi.stubGlobal("fetch", async () => refusedOrder(403, code, "Not enough balance"));
      await expect(orderSeedance()).resolves.toMatchObject({
        ok: false,
        error: { code: "insufficient_credit", message: "Not enough balance" },
      });
    }

    vi.stubGlobal("fetch", async () => errorResponse(401, "Invalid token"));
    await expect(orderSeedance()).resolves.toMatchObject({ ok: false, error: { code: "authorization_failed" } });

    vi.stubGlobal("fetch", async () => errorResponse(429, "Too many requests", { "retry-after": "12" }));
    await expect(orderSeedance()).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 12 } } },
    });

    const redirect = vi.fn(
      async () => new Response(null, { status: 307, headers: { location: "https://attacker.example/v1/videos" } }),
    );
    vi.stubGlobal("fetch", redirect);
    await expect(orderSeedance()).resolves.toMatchObject({ ok: false, error: { code: "provider_error" } });
    expect(redirect).toHaveBeenCalledOnce();
  });

  it("warns before a second order only when it is unknown whether Flatkey took the first", async () => {
    for (const answer of [
      () => new Response("<html>Bad gateway</html>", { status: 502 }),
      () => Response.json({ message: "Bad gateway" }, { status: 502 }),
      () => errorResponse(502, "Bad gateway"),
      () => Response.json({ code: "success", message: "Task accepted", status: "queued" }),
    ]) {
      vi.stubGlobal("fetch", async () => answer());
      await expect(orderSeedance()).resolves.toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/ \(the order may have been accepted and billed; look at/) },
      });
    }

    vi.stubGlobal("fetch", async () => refusedOrder(503, "get_channel_failed", "The model is busy"));
    await expect(orderSeedance()).resolves.toMatchObject({ ok: false, error: { message: "The model is busy" } });
  });
});
