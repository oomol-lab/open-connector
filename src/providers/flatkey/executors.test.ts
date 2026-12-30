import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { Buffer } from "node:buffer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateActionInput } from "../../core/validation.ts";
import { setupProviderFetchTest, stubFetch } from "../provider-test-fetch.ts";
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
const photo = "https://cdn.example.com/kite.png";
const createImage = (input: Record<string, unknown>, executionContext = context) =>
  executors["flatkey.create_image"]!({ prompt: "A red kite over a beach", ...input }, executionContext);
const imageLink = (url: string) => ({ ok: true, output: { images: [{ url }] } });
const imageBytes = () => ({ mimeType: "image/png", data: Buffer.from("kite").toString("base64") });
/** Answers a reference image with a file and an order with the given answer. */
const stubImageOrder = (answer: () => Response) =>
  stubFetch((request) =>
    request.url === photo ? new Response("photo", { headers: { "content-type": "image/png" } }) : answer(),
  );

function storageContext(files: File[] = []): ExecutionContext {
  const unexpected = async () => {
    throw new Error("unexpected call");
  };
  return {
    ...context,
    transitFiles: {
      maxBytes: 1024,
      create: async (file) => {
        files.push(file);
        const { name, size, type } = file;
        return { fileId: name, downloadUrl: `https://files.example/${name}`, sizeBytes: size, name, mimeType: type };
      },
      read: unexpected,
      delete: unexpected,
    },
  };
}

beforeEach(setupProviderFetchTest);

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

  it("sends each image family the fields that it reads and returns the link", async () => {
    const link = "https://files.example/kite.png";
    const calls = stubImageOrder(() => Response.json({ created: 1, data: [{ url: link, b64_json: "" }] }));

    const input = { model: "gpt-image-2.6-flare", size: "1536x1024", quality: "low" };
    await expect(createImage(input, storageContext())).resolves.toEqual(imageLink(link));
    await createImage({ model: "seedream-5-0", size: "2K", reference_image_urls: [photo] });
    await createImage({ model: "grok-imagine-image-2.0", ratio: "16:9", resolution: "2K" });

    expect(calls.map((call) => call.url)).toEqual(Array(3).fill("https://router.flatkey.ai/v1/images/generations"));
    const prompt = "A red kite over a beach";
    await expect(Promise.all(calls.map((call) => call.json()))).resolves.toEqual([
      { model: "gpt-image-2.6-flare", prompt, size: "1536x1024", quality: "low", temp_url: true },
      { model: "seedream-5-0", prompt, size: "2K", image: [photo], watermark: false, response_format: "url" },
      { model: "grok-imagine-image-2.0", prompt, aspect_ratio: "16:9", resolution: "2k", response_format: "url" },
    ]);
  });

  it("uploads reference images to GPT Image and Grok models", async () => {
    const calls = stubImageOrder(() => Response.json({ data: [{ url: "https://files.example/kite.png" }] }));

    await createImage({ model: "gpt-image-2.6-flare", reference_image_urls: [photo] }, storageContext());
    await createImage({ model: "grok-imagine-image-2.0", ratio: "1:1", reference_image_urls: [photo, photo] });

    const orders = calls.filter((call) => call.method === "POST");
    expect(orders.map((call) => call.url)).toEqual(Array(2).fill("https://router.flatkey.ai/v1/images/edits"));
    const forms = await Promise.all(orders.map((call) => call.formData()));
    const parts = forms.map((form) =>
      [...form].map(([name, value]) => [name, typeof value === "string" ? value : `${value.name} (${value.type})`]),
    );
    const prompt = ["prompt", "A red kite over a beach"];
    expect(parts).toEqual([
      [["model", "gpt-image-2.6-flare"], prompt, ["temp_url", "true"], ["image", "reference-1.png (image/png)"]],
      [
        ["model", "grok-imagine-image-2.0"],
        prompt,
        ["aspect_ratio", "1:1"],
        ["response_format", "url"],
        ["image[]", "reference-1.png (image/png)"],
        ["image[]", "reference-2.png (image/png)"],
      ],
    ]);
  });

  it("gives Gemini models the reference bytes and stores the image bytes that they return", async () => {
    const calls = stubImageOrder(() =>
      Response.json({ candidates: [{ content: { parts: [{ text: "Here it is." }, { inlineData: imageBytes() }] } }] }),
    );
    const files: File[] = [];
    const input = { model: "gemini-nano-banana-3", ratio: "9:16", resolution: "2K", reference_image_urls: [photo] };

    await expect(createImage(input, storageContext(files))).resolves.toEqual(
      imageLink("https://files.example/flatkey.png"),
    );
    await expect(files[0]!.text()).resolves.toBe("kite");
    expect(calls[1]!.url).toBe("https://router.flatkey.ai/v1beta/models/gemini-nano-banana-3:generateContent");
    const reference = { mimeType: "image/png", data: Buffer.from("photo").toString("base64") };
    await expect(calls[1]!.json()).resolves.toEqual({
      contents: [{ role: "user", parts: [{ text: "A red kite over a beach" }, { inlineData: reference }] }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio: "9:16", imageSize: "2K" },
      },
    });
  });

  it("refuses what an image model cannot use before anything is paid", async () => {
    const page = "https://cdn.example.com/page";
    const large = "https://cdn.example.com/large.png";
    const moved = "https://cdn.example.com/moved.png";
    const calls = stubFetch((request) => {
      if (request.url === moved) {
        return new Response(null, { status: 302, headers: { location: "http://cdn.example.com/kite.png" } });
      }
      return request.url === large
        ? new Response(new Uint8Array(11 * 1024 * 1024), { headers: { "content-type": "image/png" } })
        : new Response("<html></html>", { headers: { "content-type": "text/html" } });
    });

    for (const input of [
      { model: "gemini-nano-banana-3", size: "1024x1024" },
      { model: "seedream-5-0", ratio: "16:9" },
      { model: "grok-imagine-image-2.0", quality: "low" },
      { model: "gpt-image-2.6-flare", resolution: "2K" },
      { model: "seedream-5-0", reference_image_urls: ["https://169.254.169.254/latest/meta-data/"] },
      { model: "gpt-image-2.6-flare", reference_image_urls: [page] },
      { model: "gpt-image-2.6-flare", reference_image_urls: [moved] },
      { model: "gemini-nano-banana-3", reference_image_urls: [large, large] },
    ]) {
      await expect(createImage(input, storageContext())).resolves.toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
    for (const model of ["gemini-nano-banana-3", "gpt-image-2.6-flare"]) {
      await expect(createImage({ model })).resolves.toMatchObject({
        ok: false,
        error: {
          message: expect.stringMatching(/ can return image bytes, which need configured transit file storage$/),
        },
      });
    }
    expect(calls.filter((call) => call.method === "POST" || call.url.startsWith("http:"))).toEqual([]);
  });

  it("warns before a second order when no image comes back, or none that can be read or stored", async () => {
    const billed = { ok: false, error: { message: expect.stringMatching(/ \(the order may have been accepted and/) } };
    stubImageOrder(() => Response.json({ candidates: [{ content: { parts: [{ text: "I cannot draw that." }] } }] }));
    await expect(createImage({ model: "gemini-nano-banana-3" }, storageContext())).resolves.toMatchObject(billed);

    // The code of an accepted order is not the code of a refusal.
    stubImageOrder(() => Response.json({ code: "success", message: "Task accepted", data: [] }));
    await expect(createImage({ model: "gpt-image-2.6-flare" }, storageContext())).resolves.toMatchObject(billed);

    stubImageOrder(() => new Response("{}", { headers: { "content-length": "100000000" } }));
    await expect(createImage({ model: "gemini-nano-banana-3" }, storageContext())).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/^Flatkey response exceeds \d+ bytes \(the order may have been/) },
    });

    stubImageOrder(() => Response.json({ data: [{ b64_json: imageBytes().data }] }));
    const full = storageContext();
    full.transitFiles!.create = async () => {
      throw new Error("disk full at /var/transit");
    };
    const result = await createImage({ model: "gpt-image-2.6-flare" }, full);
    expect(result).toMatchObject(billed);
    expect(JSON.stringify(result)).not.toContain("disk full");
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
