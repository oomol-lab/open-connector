import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "lpl_test",
  values: { apiKey: "lpl_test" },
  profile: { accountId: "account", displayName: "Test", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = { getCredential: async () => credential };

const textInput = { model: "seedance-2.5", prompt: "A paper lantern over a harbour", duration: 5 };

const queued = {
  id: "vgen_1",
  object: "video.generation",
  status: "queued",
  model: "seedance-2.5",
  usd_payg_reserved: 0.76,
  estimated_seconds: 138,
  deadline_at: "2026-12-23T09:12:44Z",
};

const succeeded = {
  id: "vgen_1",
  object: "video.generation",
  status: "succeeded",
  model: "seedance-2.5",
  video: { url: "https://media.loopling.ai/clip.mp4?sig=1", expires_at: "2026-12-30T08:15:02Z", duration_seconds: 5 },
  usd_payg_reserved: 0.76,
  usd_payg_charged: 0.76,
};

const account = {
  object: "account",
  user_id: "user_1",
  key: { id: "key_1", name: "agents", ink_limit: 5000, ink_charged: 1290, ink_reserved: 0 },
  ink: { balance: 8716, usd_payg_equivalent: 87.16 },
};

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
});

function stubFetch(handler: (request: Request) => Response | Promise<Response>): Request[] {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(request.clone());
    return handler(request);
  });
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  return calls;
}

function refusal(status: number, type: string, code: string, message: string, headers?: Record<string, string>) {
  return Response.json({ error: { type, code, message, request_id: "req_1" } }, { status, headers });
}

describe("loopling.create_video", () => {
  it("submits a text prompt with the key, an idempotency key and the client name", async () => {
    const calls = stubFetch(() => Response.json(queued, { status: 202 }));

    const result = await executors["loopling.create_video"]!(textInput, context);

    expect(result).toEqual({ ok: true, output: { generation: queued } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://loopling.ai/v1/video/generations");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer lpl_test");
    expect(calls[0]!.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
    expect(await calls[0]!.json()).toEqual({ ...textInput, metadata: { client: "open-connector" } });
  });

  it("submits frame images and every option under the names of the API", async () => {
    const calls = stubFetch(() => Response.json(queued, { status: 202 }));

    await executors["loopling.create_video"]!(
      {
        ...textInput,
        resolution: "480p",
        aspectRatio: "16:9",
        generateAudio: false,
        seed: 7,
        firstFrameUrl: "file_0b7c6f1e2d4a4e8b9c3f5a1d7e2b8c40",
        lastFrameUrl: "https://example.com/last.png",
        idempotencyKey: "job-8812",
      },
      context,
    );

    expect(calls[0]!.headers.get("idempotency-key")).toBe("job-8812");
    expect(await calls[0]!.json()).toEqual({
      ...textInput,
      resolution: "480p",
      aspect_ratio: "16:9",
      generate_audio: false,
      seed: 7,
      first_frame_url: "file_0b7c6f1e2d4a4e8b9c3f5a1d7e2b8c40",
      last_frame_url: "https://example.com/last.png",
      metadata: { client: "open-connector" },
    });
  });

  it.each([
    ["a lost connection", () => Promise.reject(new TypeError("fetch failed")), 502],
    ["a gateway page", () => new Response("<html>Bad gateway</html>", { status: 502 }), 502],
    ["a gateway error in JSON", () => Response.json({ error: { message: "Upstream timeout" } }, { status: 504 }), 504],
    ["an internal error", () => refusal(500, "server_error", "internal_error", "Something went wrong."), 500],
    ["an unreadable answer", () => new Response("<html>OK</html>", { status: 200 }), 502],
  ])("names the idempotency key it sent after %s", async (_case, answer, status) => {
    const calls = stubFetch(answer);

    const result = await executors["loopling.create_video"]!(textInput, context);

    const sentKey = calls[0]!.headers.get("idempotency-key");
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: expect.stringContaining(`idempotencyKey ${sentKey}`),
        details: { status, details: { idempotencyKey: sentKey } },
      },
    });
  });

  it.each([
    [400, "invalid_request_error", "invalid_duration", "invalid_input", 400],
    [401, "authentication_error", "invalid_api_key", "authorization_failed", 401],
    [402, "insufficient_ink_error", "insufficient_ink", "insufficient_credit", 402],
    [403, "permission_error", "tier_gated", "insufficient_credit", 402],
    [409, "invalid_request_error", "idempotency_conflict", "invalid_input", 409],
    [422, "invalid_request_error", "content_rejected", "invalid_input", 422],
    [503, "provider_error", "provider_unavailable", "provider_error", 503],
  ])("passes on a %i %s %s as %s", async (status, type, reason, code, mappedStatus) => {
    const calls = stubFetch(() => refusal(status, type, reason, "The reason in loopling's words"));

    const result = await executors["loopling.create_video"]!(textInput, context);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code,
        message: "The reason in loopling's words",
        details: { status: mappedStatus, details: { error: { code: reason, request_id: "req_1" } } },
      },
    });
    expect(calls).toHaveLength(1);
  });

  it("keeps Retry-After when too many videos run at once", async () => {
    stubFetch(() =>
      refusal(429, "rate_limit_error", "concurrency_limit", "20 videos are running", { "retry-after": "15" }),
    );

    expect(await executors["loopling.create_video"]!(textInput, context)).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 15 } } },
    });
  });
});

describe("loopling videos", () => {
  it("returns a finished video with its link and what it cost", async () => {
    const calls = stubFetch(() => Response.json(succeeded));

    const result = await executors["loopling.get_video"]!({ id: "vgen_1" }, context);

    expect(result).toEqual({ ok: true, output: { generation: succeeded } });
    expect(calls[0]!.url).toBe("https://loopling.ai/v1/video/generations/vgen_1");
  });

  it("reports no cost while the video still runs", async () => {
    stubFetch(() => Response.json({ ...queued, status: "running", progress: 40 }));

    const result = await executors["loopling.get_video"]!({ id: "vgen_1" }, context);

    expect(result).toMatchObject({ ok: true, output: { generation: { status: "running", progress: 40 } } });
    expect(result).not.toHaveProperty("output.generation.usd_payg_charged");
  });

  it("posts a cancellation and passes on the refusal once the video runs", async () => {
    const calls = stubFetch(() =>
      refusal(409, "invalid_request_error", "not_cancellable", "The generation has already started"),
    );

    const result = await executors["loopling.cancel_video"]!({ id: "vgen_1" }, context);

    expect(result).toMatchObject({ ok: false, error: { message: "The generation has already started" } });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://loopling.ai/v1/video/generations/vgen_1/cancel");
  });

  it("rejects an id that would leave the path of the video", async () => {
    const calls = stubFetch(() => Response.json(succeeded));

    expect(await executors["loopling.get_video"]!({ id: ".." }, context)).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(calls).toHaveLength(0);
  });
});

describe("loopling.list_models", () => {
  it("leaves out image models, paused models and paused resolutions", async () => {
    const constraints = {
      resolutions: ["480p", "1080p"],
      aspect_ratios: ["16:9", "9:16"],
      duration_seconds: { min: 4, max: 30 },
      frames: true,
    };
    const pricing = { unit: "second", usd_payg_per_second: { "480p": 0.07, "1080p": 0.15 } };
    const model = { type: "video", available: true, constraints, pricing };
    stubFetch(() =>
      Response.json({
        object: "list",
        data: [
          { ...model, id: "both-frames", label: "Both frames", availability: { resolutions: { "1080p": false } } },
          { ...model, id: "first-only", label: "First only", constraints: { ...constraints, last_frame: false } },
          {
            ...model,
            id: "text-only",
            label: "Text only",
            constraints: { ...constraints, frames: false, sound_always: true },
          },
          { ...model, id: "paused", label: "Paused", available: false },
          { id: "image", type: "image", label: "Image", available: true, constraints: { sizes: ["1K"] } },
        ],
      }),
    );

    const result = await executors["loopling.list_models"]!({}, context);

    expect(result).toMatchObject({
      ok: true,
      output: {
        models: [
          {
            id: "both-frames",
            resolutions: ["480p"],
            usdPerSecond: { "480p": 0.07 },
            firstFrame: true,
            lastFrame: true,
          },
          { id: "first-only", resolutions: ["480p", "1080p"], firstFrame: true, lastFrame: false, soundAlways: false },
          { id: "text-only", firstFrame: false, lastFrame: false, soundAlways: true },
        ],
      },
    });
  });
});

describe("loopling.upload_image", () => {
  it("uploads a transit file as the multipart part named file", async () => {
    const calls = stubFetch(() =>
      Response.json({ id: "file_1", object: "file", kind: "image", expires_at: null }, { status: 201 }),
    );
    const image = new File([new Uint8Array([1, 2, 3])], "frame.png", { type: "image/png" });

    const result = await executors["loopling.upload_image"]!(
      { file: { fileId: "transit_1" } },
      { ...context, transitFiles: transitFilesWith(image) },
    );

    expect(result).toMatchObject({ ok: true, output: { file: { id: "file_1" } } });
    expect(calls[0]!.url).toBe("https://loopling.ai/v1/files");
    expect(calls[0]!.headers.get("content-type")).toMatch(/^multipart\/form-data; boundary=/);
    const part = (await calls[0]!.formData()).get("file") as File;
    expect([part.name, part.type, part.size]).toEqual(["frame.png", "image/png", 3]);
  });

  it("refuses an image over 20 MiB without sending it", async () => {
    const calls = stubFetch(() => Response.json({}, { status: 201 }));
    const image = new File([new Uint8Array([1, 2, 3])], "frame.png", { type: "image/png" });

    const result = await executors["loopling.upload_image"]!(
      { file: { fileId: "transit_1" } },
      { ...context, transitFiles: transitFilesWith(image, 20 * 1024 * 1024 + 1) },
    );

    expect(result).toMatchObject({ ok: false, error: { message: "loopling accepts images up to 20 MiB." } });
    expect(calls).toHaveLength(0);
  });

  function transitFilesWith(file: File, sizeBytes = file.size): NonNullable<ExecutionContext["transitFiles"]> {
    return {
      maxBytes: 100 * 1024 * 1024,
      async create() {
        throw new Error("not used");
      },
      async delete() {
        throw new Error("not used");
      },
      async read(fileId) {
        return { fileId, file, name: file.name, mimeType: file.type, sizeBytes };
      },
    };
  }
});

describe("loopling credentials", () => {
  it("reads the account behind the key without starting anything", async () => {
    const calls = stubFetch(() => Response.json(account));

    const result = await credentialValidators.apiKey!(
      { apiKey: "lpl_new", values: { apiKey: "lpl_new" } },
      { fetcher: fetch },
    );

    expect(result).toMatchObject({ profile: { accountId: "user_1", displayName: "agents" } });
    expect([calls[0]!.method, calls[0]!.url]).toEqual(["GET", "https://loopling.ai/v1/me"]);
  });

  it("reports a wrong key as an input error of the connect form", async () => {
    stubFetch(() => refusal(401, "authentication_error", "invalid_api_key", "The API key is invalid."));

    await expect(
      credentialValidators.apiKey!({ apiKey: "lpl_bad", values: { apiKey: "lpl_bad" } }, { fetcher: fetch }),
    ).rejects.toMatchObject({ status: 400, message: "The API key is invalid." });
  });

  it("returns the balance and the key limit in USD", async () => {
    stubFetch(() => Response.json(account));

    expect(await executors["loopling.get_balance"]!({}, context)).toEqual({
      ok: true,
      output: { balanceUsd: 87.16, keyLimitUsd: 50, keyChargedUsd: 12.9 },
    });
  });
});
