import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { validateActionInput } from "../../core/validation.ts";
import { haryaiActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-haryai-key",
  values: { apiKey: "test-haryai-key" },
  profile: { accountId: "api_key", displayName: "HaryAI API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

const tasksUrl = "https://api.haryai.com/api/v3/contents/generations/tasks";
const seedance = { model: "doubao-seedance-2-5-260628", prompt: "a cat dancing in the rain", duration: 5 };
const happywan = { model: "happywan", prompt: "a cat dancing in the rain", duration: 5 };

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
});

/** A success reply over the size limit of the shared JSON reader. */
function oversizedReply() {
  return new Response("{}", { headers: { "content-length": String(1024 ** 4) } });
}

function stubFetch(handler: (request: Request) => Response | Promise<Response>) {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(request);
    return handler(request);
  });
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  return calls;
}

function transitContext() {
  const files: File[] = [];
  const transitFiles = {
    maxBytes: 1024,
    create: async (file: File) => {
      files.push(file);
      return {
        fileId: file.name,
        downloadUrl: `https://files.example/${file.name}`,
        sizeBytes: file.size,
        name: file.name,
        mimeType: file.type,
      };
    },
    read: async () => {
      throw new Error("unexpected read");
    },
    delete: async () => true,
  };
  return { files, context: { ...context, transitFiles } as ExecutionContext };
}

describe("haryai credential", () => {
  it("validates the key against the model list and claims no account", async () => {
    const calls = stubFetch(() => Response.json({ data: [] }));

    const result = await credentialValidators.apiKey!(
      { apiKey: "test-haryai-key", values: { apiKey: "test-haryai-key" } },
      { fetcher: fetch },
    );

    expect(calls[0]!.url).toBe("https://api.haryai.com/v1/models");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-haryai-key");
    expect(result).toEqual({ metadata: { validationEndpoint: "/v1/models" } });
  });

  it("reports a refused key as bad input", async () => {
    stubFetch(() =>
      Response.json({ error: { message: "Invalid token", type: "new_api_error", code: "" } }, { status: 401 }),
    );

    await expect(
      credentialValidators.apiKey!({ apiKey: "wrong", values: { apiKey: "wrong" } }, { fetcher: fetch }),
    ).rejects.toMatchObject({ status: 400, message: "Invalid token" });
  });
});

describe("haryai.list_models", () => {
  it("keeps video and image models only", async () => {
    const models = [
      { id: "deepseek-flash", model_type: "text" },
      { id: "happywan", model_type: "video", api: "dashscope" },
      { id: "gemini-nano-banana-3", model_type: "image" },
      { id: "retired-alias" },
    ];
    stubFetch(() => Response.json({ data: models }));

    expect(await executors["haryai.list_models"]!({}, context)).toEqual({
      ok: true,
      output: { models: [models[1], models[2]] },
    });
    expect(await executors["haryai.list_models"]!({ type: "image" }, context)).toEqual({
      ok: true,
      output: { models: [models[2]] },
    });
  });
});

describe("haryai.create_video_task", () => {
  it("requires a duration", () => {
    const action = haryaiActions.find((action) => action.name === "create_video_task")!;
    expect(validateActionInput(action, seedance).valid).toBe(true);
    expect(validateActionInput(action, { model: seedance.model, prompt: seedance.prompt }).valid).toBe(false);
  });

  it.each([
    ["neither a prompt nor media", { prompt: undefined }, false],
    ["frames only", { prompt: undefined, firstFrameUrl: "https://example.com/a.jpg" }, true],
    [
      "frames mixed with references",
      { firstFrameUrl: "https://example.com/a.jpg", referenceVideoUrls: ["https://example.com/a.mp4"] },
      false,
    ],
  ])("checks %s in the schema", (_name, fields, valid) => {
    const action = haryaiActions.find((action) => action.name === "create_video_task")!;
    const input = Object.fromEntries(
      Object.entries({ ...seedance, ...fields }).filter(([, value]) => value !== undefined),
    );
    expect(validateActionInput(action, input).valid).toBe(valid);
  });

  it("posts the prompt, frames and settings in the ModelArk format", async () => {
    const calls = stubFetch(() => Response.json({ id: "task_1" }));

    const result = await executors["haryai.create_video_task"]!(
      {
        ...seedance,
        firstFrameUrl: "https://example.com/first.jpg",
        lastFrameUrl: "https://example.com/last.jpg",
        resolution: "720p",
        ratio: "16:9",
        generateAudio: false,
        returnLastFrame: true,
      },
      context,
    );

    expect(result).toEqual({ ok: true, output: { taskId: "task_1" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(tasksUrl);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-haryai-key");
    expect(await calls[0]!.json()).toEqual({
      model: "doubao-seedance-2-5-260628",
      content: [
        { type: "text", text: "a cat dancing in the rain" },
        { type: "image_url", image_url: { url: "https://example.com/first.jpg" }, role: "first_frame" },
        { type: "image_url", image_url: { url: "https://example.com/last.jpg" }, role: "last_frame" },
      ],
      duration: 5,
      resolution: "720p",
      ratio: "16:9",
      generate_audio: false,
      return_last_frame: true,
    });
  });

  it("gives each reference its own role", async () => {
    const calls = stubFetch(() => Response.json({ id: "task_1" }));

    await executors["haryai.create_video_task"]!(
      {
        ...seedance,
        duration: -1,
        ratio: "adaptive",
        referenceTask: "edit",
        referenceImageUrls: ["https://example.com/a.jpg"],
        referenceVideoUrls: ["https://example.com/a.mp4"],
        referenceAudioUrls: ["https://example.com/a.mp3"],
      },
      context,
    );

    expect(await calls[0]!.json()).toMatchObject({
      content: [
        { type: "text" },
        { type: "image_url", image_url: { url: "https://example.com/a.jpg" }, role: "reference_image" },
        { type: "video_url", video_url: { url: "https://example.com/a.mp4" }, role: "reference_video" },
        { type: "audio_url", audio_url: { url: "https://example.com/a.mp3" }, role: "reference_audio" },
      ],
      duration: -1,
      omni_reference_task_type: "edit",
    });
  });

  it.each([
    ["plain http", { firstFrameUrl: "http://example.com/a.jpg" }],
    ["a loopback address", { firstFrameUrl: "https://127.0.0.1/a.jpg" }],
    ["a private address", { referenceImageUrls: ["https://10.0.0.8/a.jpg"] }],
    ["a cloud metadata host", { referenceVideoUrls: ["https://metadata.google.internal/a.mp4"] }],
    ["embedded credentials", { referenceAudioUrls: ["https://user:pass@example.com/a.mp3"] }],
    [
      "frames mixed with references",
      { firstFrameUrl: "https://example.com/a.jpg", referenceImageUrls: ["https://example.com/b.jpg"] },
    ],
  ])("rejects %s before any request is sent", async (_name, media) => {
    const calls = stubFetch(() => Response.json({ id: "task_1" }));

    const result = await executors["haryai.create_video_task"]!({ ...seedance, ...media }, context);

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["a lost connection", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "a server error",
      () => Response.json({ error: { code: "InternalServiceError", message: "Task request failed" } }, { status: 500 }),
    ],
    ["an unreadable success", () => new Response("<html></html>")],
    ["a reply without a task id", () => Response.json({})],
    ["a success too large to read", oversizedReply],
  ])("sends once and points to list_video_tasks after %s", async (_name, handler) => {
    const calls = stubFetch(handler);

    const result = await executors["haryai.create_video_task"]!(seedance, context);

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: expect.stringContaining("list_video_tasks") },
    });
  });

  it("maps an empty balance to insufficient_credit without suggesting the task exists", async () => {
    stubFetch(() =>
      Response.json(
        { error: { message: "Your balance has run out", type: "new_api_error", code: "insufficient_user_quota" } },
        { status: 402 },
      ),
    );

    const result = await executors["haryai.create_video_task"]!(seedance, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "insufficient_credit", message: "insufficient_user_quota: Your balance has run out" },
    });
  });

  it("treats a 413 from the upstream as a refusal", async () => {
    stubFetch(() => Response.json({ error: { code: "InvalidParameter", message: "Too large" } }, { status: 413 }));

    const result = await executors["haryai.create_video_task"]!(seedance, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "InvalidParameter: Too large" },
    });
  });

  it("keeps the retry delay of a rate-limited request", async () => {
    stubFetch(() =>
      Response.json(
        { error: { code: "RateLimitExceeded", message: "Busy" } },
        { status: 429, headers: { "retry-after": "7" } },
      ),
    );

    const result = await executors["haryai.create_video_task"]!(seedance, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 7 } } },
    });
  });
});

describe("haryai.render_video_draft", () => {
  it("sends only the model and the draft task", async () => {
    const calls = stubFetch(() => Response.json({ id: "task_2" }));

    const result = await executors["haryai.render_video_draft"]!(
      { model: seedance.model, draftTaskId: "task_1" },
      context,
    );

    expect(result).toEqual({ ok: true, output: { taskId: "task_2" } });
    expect(await calls[0]!.json()).toEqual({
      model: seedance.model,
      content: [{ type: "draft_task", draft_task: { id: "task_1" } }],
    });
  });
});

describe("haryai.get_video_task", () => {
  it.each([
    { id: "task_1", model: seedance.model, status: "running" },
    {
      id: "task_1",
      model: seedance.model,
      status: "succeeded",
      content: { video_url: "https://api.haryai.com/video.mp4", last_frame_url: "https://example.com/last.png" },
      usage: { completion_tokens: 108000, total_tokens: 108000 },
    },
    { id: "task_1", model: seedance.model, status: "failed", error: { code: "InvalidParameter", message: "Refused" } },
  ])("returns a $status task as the API reports it", async (task) => {
    const calls = stubFetch(() => Response.json(task));

    const result = await executors["haryai.get_video_task"]!({ taskId: "task_1" }, context);

    expect(result).toEqual({ ok: true, output: { task } });
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(`${tasksUrl}/task_1`);
  });

  it.each([
    ["created", "queued"],
    ["cancelled", "failed"],
    ["expired", "failed"],
  ])("reports a %s task as %s when polling and listing", async (upstream, status) => {
    const task = { id: "task_1", model: seedance.model, status: upstream };
    stubFetch((request) => Response.json(request.url.includes("?") ? { items: [task], total: 1 } : task));

    expect(await executors["haryai.get_video_task"]!({ taskId: "task_1" }, context)).toEqual({
      ok: true,
      output: { task: { ...task, status } },
    });
    expect(await executors["haryai.list_video_tasks"]!({}, context)).toEqual({
      ok: true,
      output: { tasks: [{ ...task, status }], total: 1 },
    });
  });

  it("refuses a status it does not know", async () => {
    stubFetch(() => Response.json({ id: "task_1", status: "paused" }));

    expect(await executors["haryai.get_video_task"]!({ taskId: "task_1" }, context)).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: expect.stringContaining("unknown status: paused") },
    });
  });

  it("keeps a task id inside its path segment", async () => {
    const calls = stubFetch(() => Response.json({ id: "x", status: "queued" }));

    expect(await executors["haryai.get_video_task"]!({ taskId: ".." }, context)).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);

    await executors["haryai.get_video_task"]!({ taskId: "../models?x" }, context);
    expect(calls[0]!.url).toBe(`${tasksUrl}/..%2Fmodels%3Fx`);
  });
});

describe("haryai.list_video_tasks", () => {
  it("passes the filters on and repeats the task ids", async () => {
    const task = { id: "task_1", model: seedance.model, status: "succeeded" };
    const calls = stubFetch(() => Response.json({ items: [task], total: 3 }));

    const result = await executors["haryai.list_video_tasks"]!(
      { status: "succeeded", model: seedance.model, taskIds: ["task_1", "task_2"], page: 2, pageSize: 1 },
      context,
    );

    expect(result).toEqual({ ok: true, output: { tasks: [task], total: 3 } });
    const query = new URL(calls[0]!.url).searchParams;
    expect(query.get("page_num")).toBe("2");
    expect(query.get("page_size")).toBe("1");
    expect(query.get("filter.status")).toBe("succeeded");
    expect(query.get("filter.model")).toBe(seedance.model);
    expect(query.getAll("filter.task_ids")).toEqual(["task_1", "task_2"]);
  });
});

describe("haryai Wan video tasks", () => {
  it("posts the DashScope format and returns the task id", async () => {
    const calls = stubFetch(() =>
      Response.json({ request_id: "r", output: { task_id: "task_3", task_status: "PENDING" } }),
    );

    const result = await executors["haryai.create_wan_video_task"]!(
      {
        ...happywan,
        resolution: "720p",
        ratio: "16:9",
        generateAudio: true,
        referenceVideoUrls: ["https://example.com/a.mp4"],
        referenceTask: "extend",
      },
      context,
    );

    expect(result).toEqual({ ok: true, output: { taskId: "task_3" } });
    expect(calls[0]!.url).toBe("https://api.haryai.com/api/v1/services/aigc/video-generation/video-synthesis");
    expect(calls[0]!.headers.get("x-dashscope-async")).toBe("enable");
    expect(await calls[0]!.json()).toEqual({
      model: "happywan",
      input: {
        prompt: "a cat dancing in the rain",
        media: [{ type: "reference_video", url: "https://example.com/a.mp4" }],
      },
      parameters: { duration: 5, resolution: "720P", ratio: "16:9", audio: true, reference_task_type: "extend" },
    });
  });

  it("takes the plain reference mode", () => {
    const action = haryaiActions.find((action) => action.name === "create_wan_video_task")!;
    const input = { ...happywan, referenceImageUrls: ["https://example.com/a.jpg"], referenceTask: "reference" };
    expect(validateActionInput(action, input).valid).toBe(true);
    expect(validateActionInput(action, { ...input, firstFrameUrl: "https://example.com/b.jpg" }).valid).toBe(false);
  });

  it("warns before a second submission when the outcome is unknown", async () => {
    const calls = stubFetch(() => Promise.reject(new TypeError("fetch failed")));

    const result = await executors["haryai.create_wan_video_task"]!(happywan, context);

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("may have been accepted and billed") },
    });
  });

  it("returns the output of a polled task", async () => {
    const output = { task_id: "task_3", task_status: "SUCCEEDED", video_url: "https://api.haryai.com/video.mp4" };
    const calls = stubFetch(() => Response.json({ request_id: "r", output }));

    const result = await executors["haryai.get_wan_video_task"]!({ taskId: "task_3" }, context);

    expect(calls[0]!.url).toBe("https://api.haryai.com/api/v1/tasks/task_3");
    expect(result).toEqual({ ok: true, output: { task: output } });
  });
});

describe("haryai.generate_image", () => {
  it("asks for image URLs", async () => {
    const calls = stubFetch(() => Response.json({ data: [{ url: "https://media.example/1.png", size: "1872x1248" }] }));

    const result = await executors["haryai.generate_image"]!(
      { model: "dola-seedream-5-5-261028", prompt: "green tea", size: "1.5K", count: 1 },
      context,
    );

    expect(result).toEqual({ ok: true, output: { images: [{ url: "https://media.example/1.png" }] } });
    expect(calls[0]!.url).toBe("https://api.haryai.com/v1/images/generations");
    expect(await calls[0]!.json()).toEqual({
      model: "dola-seedream-5-5-261028",
      prompt: "green tea",
      size: "1.5K",
      n: 1,
      response_format: "url",
    });
  });

  it("uploads reference images to the edits endpoint", async () => {
    const calls = stubFetch((request) =>
      request.url.startsWith("https://example.com/")
        ? new Response("jpeg", { headers: { "content-type": "image/jpeg" } })
        : Response.json({ data: [{ url: "https://media.example/1.png" }] }),
    );

    await executors["haryai.generate_image"]!(
      {
        model: "gemini-nano-banana-3",
        prompt: "make the cup red",
        aspectRatio: "16:9",
        imageSize: "2K",
        referenceImageUrls: ["https://example.com/a.jpg", "https://example.com/b.jpg"],
      },
      context,
    );

    expect(calls).toHaveLength(3);
    expect(calls[0]!.headers.has("authorization")).toBe(false);
    expect(calls[2]!.url).toBe("https://api.haryai.com/v1/images/edits");
    const form = await calls[2]!.formData();
    expect(form.get("aspect_ratio")).toBe("16:9");
    expect(form.get("image_size")).toBe("2K");
    expect(form.get("response_format")).toBe("url");
    expect(form.has("size")).toBe(false);
    expect(form.getAll("image").map((file) => (file as File).name)).toEqual(["reference-1.jpeg", "reference-2.jpeg"]);
  });

  it("refuses reference images that are too large together before submitting", async () => {
    const image = new Uint8Array(17 * 1024 * 1024);
    const calls = stubFetch(() => new Response(image, { headers: { "content-type": "image/png" } }));

    const result = await executors["haryai.generate_image"]!(
      {
        model: "gemini-nano-banana-3",
        prompt: "combine them",
        referenceImageUrls: [1, 2, 3, 4, 5].map((index) => `https://example.com/${index}.png`),
      },
      context,
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "referenceImageUrls must not exceed 64 MiB together" },
    });
    // The fourth image passes the limit, so the fifth is not downloaded and nothing reaches HaryAI.
    expect(calls.map((call) => new URL(call.url).host)).toEqual(Array(4).fill("example.com"));
  });

  it("stores the image bytes GPT-Image returns", async () => {
    const calls = stubFetch(() => Response.json({ data: [{ b64_json: Buffer.from("png").toString("base64") }] }));
    const transit = transitContext();

    const result = await executors["haryai.generate_image"]!(
      { model: "gpt-image-2.6-flare", prompt: "green tea", size: "1024x1024", quality: "low" },
      transit.context,
    );

    expect(await calls[0]!.json()).toEqual({
      model: "gpt-image-2.6-flare",
      prompt: "green tea",
      size: "1024x1024",
      quality: "low",
    });
    expect(result).toEqual({ ok: true, output: { images: [{ url: "https://files.example/haryai-1.png" }] } });
    expect(await transit.files[0]!.text()).toBe("png");
  });

  it.each([
    ["a reply without images", () => Response.json({})],
    ["an image without a URL", () => Response.json({ data: [{}] })],
    ["a success too large to read", oversizedReply],
  ])("warns that the image may be billed after %s", async (_name, handler) => {
    const calls = stubFetch(handler);

    const result = await executors["haryai.generate_image"]!(
      { model: "dola-seedream-5-5-261028", prompt: "green tea" },
      context,
    );

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: expect.stringContaining("may have been accepted and billed") },
    });
  });

  it("warns that the image may be billed when it cannot be stored", async () => {
    stubFetch(() => Response.json({ data: [{ b64_json: Buffer.from("png").toString("base64") }] }));
    const transit = transitContext();
    transit.context.transitFiles!.create = async () => {
      throw new Error("disk full at /var/transit");
    };

    const result = await executors["haryai.generate_image"]!(
      { model: "gpt-image-2.6-flare", prompt: "green tea" },
      transit.context,
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: expect.stringContaining("may have been accepted and billed") },
    });
    expect(JSON.stringify(result)).not.toContain("disk full");
  });

  it("does not start a GPT-Image request whose result could not be stored", async () => {
    const calls = stubFetch(() => Response.json({ data: [] }));

    const result = await executors["haryai.generate_image"]!(
      { model: "gpt-image-2.6-flare", prompt: "green tea" },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
    expect(calls).toHaveLength(0);
  });
});
