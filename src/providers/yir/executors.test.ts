import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-yir-key",
  values: { apiKey: "test-yir-key" },
  profile: { accountId: "api_key", displayName: "Yir API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

const queuedJob = {
  id: "job_1",
  object: "job",
  status: "queued",
  model: "prodia/flux-fast-schnell",
  error: null,
  created_at: 1765000000,
};

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.unstubAllGlobals();
});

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

function yirError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message, retryable: false }, request_id: "req_1" }, { status });
}

describe("yir.create_job", () => {
  it("posts the job to the endpoint of its kind with the bearer key and an idempotency key", async () => {
    const calls = stubFetch(() => Response.json(queuedJob, { status: 202 }));

    const result = await executors["yir.create_job"]!(
      {
        kind: "image",
        model: "prodia/flux-fast-schnell",
        input: { type: "text", prompt: "a paper boat" },
        routing: { preference: "cost", fallback: true },
        maxCost: "0.01",
        idempotencyKey: "request-1",
      },
      context,
    );

    expect(result).toMatchObject({ ok: true, output: { job: { id: "job_1", status: "queued" } } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://gateway.yir.ai/v1/images/generations");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-yir-key");
    expect(calls[0]!.headers.get("idempotency-key")).toBe("request-1");
    expect(await calls[0]!.json()).toEqual({
      model: "prodia/flux-fast-schnell",
      input: { type: "text", prompt: "a paper boat" },
      parameters: {},
      routing: { preference: "cost", fallback: true },
      max_cost: "0.01",
    });
  });

  it("generates an idempotency key when none is given", async () => {
    const calls = stubFetch(() => Response.json(queuedJob, { status: 202 }));

    await executors["yir.create_job"]!(
      { kind: "3d", model: "tripo/tripo-p2", input: { type: "text", prompt: "a teapot" } },
      context,
    );

    expect(calls[0]!.url).toBe("https://gateway.yir.ai/v1/3d/generations");
    expect(calls[0]!.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("rejects an explicit idempotency key that is blank instead of replacing it with a random one", async () => {
    const calls = stubFetch(() => Response.json(queuedJob, { status: 202 }));

    const result = await executors["yir.create_job"]!(
      { kind: "image", model: "prodia/flux-fast-schnell", input: { type: "text", prompt: "x" }, idempotencyKey: "  " },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(calls).toHaveLength(0);
  });

  it("keeps the retry delay and the request id of a rate-limited request", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({
            error: { code: "YIR_RATE_LIMITED", message: "Slow down.", retryable: true },
            request_id: "req_9",
          }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": "12" } },
        ),
    );

    const result = await executors["yir.create_job"]!(
      { kind: "image", model: "prodia/flux-fast-schnell", input: { type: "text", prompt: "x" } },
      context,
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { request_id: "req_9", retryAfterSeconds: 12 } } },
    });
  });

  it("keeps a rate limit that carries no Yir error code", async () => {
    stubFetch(() => new Response("", { status: 429, headers: { "retry-after": "5" } }));

    const result = await executors["yir.create_job"]!(
      { kind: "image", model: "prodia/flux-fast-schnell", input: { type: "text", prompt: "x" } },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "rate_limited" } });
  });

  it("treats an unknown error code that names an object property as an input error", async () => {
    stubFetch(() => yirError(409, "constructor", "Conflict."));

    const result = await executors["yir.create_job"]!(
      { kind: "image", model: "prodia/flux-fast-schnell", input: { type: "text", prompt: "x" } },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input", details: { status: 400 } } });
  });

  it("maps an insufficient balance to insufficient_credit", async () => {
    stubFetch(() => yirError(402, "YIR_INSUFFICIENT_BALANCE", "Top up your balance to continue."));

    const result = await executors["yir.create_job"]!(
      { kind: "video", model: "bytedance/seedance-2.0", input: { type: "text", prompt: "x" } },
      context,
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "insufficient_credit",
        message: "YIR_INSUFFICIENT_BALANCE: Top up your balance to continue.",
      },
    });
  });

  it("reports an account restriction as an input error rather than a credential failure", async () => {
    stubFetch(() => yirError(403, "YIR_ACCOUNT_RESTRICTED", "Submissions are paused."));

    const result = await executors["yir.create_job"]!(
      { kind: "image", model: "openai/gpt-image-2", input: { type: "text", prompt: "x" } },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });
});

describe("yir.quote_job", () => {
  it("posts the request to the quote endpoint of its kind", async () => {
    const calls = stubFetch(() =>
      Response.json({
        object: "quote",
        model: "suno/suno-v6",
        operation: "generate_music",
        currency: "USD",
        supply: { available: true, issues: [] },
        expected_amount: "0.1",
      }),
    );

    const result = await executors["yir.quote_job"]!(
      { kind: "audio", model: "suno/suno-v6", input: { type: "text", prompt: "lofi rain" } },
      context,
    );

    expect(result).toMatchObject({ ok: true, output: { quote: { expected_amount: "0.1" } } });
    expect(calls[0]!.url).toBe("https://gateway.yir.ai/v1/audio/quotes");
    expect(await calls[0]!.json()).toEqual({
      model: "suno/suno-v6",
      input: { type: "text", prompt: "lofi rain" },
      parameters: {},
    });
  });

  it("does not report a quote without supply availability as a success", async () => {
    stubFetch(() => Response.json({ model: "suno/suno-v6", operation: "generate_music", currency: "USD" }));

    const result = await executors["yir.quote_job"]!(
      { kind: "audio", model: "suno/suno-v6", input: { type: "text", prompt: "lofi rain" } },
      context,
    );

    expect(result).toMatchObject({ ok: false });
  });
});

describe("yir.get_job and yir.cancel_job", () => {
  it("reads and cancels a job by id", async () => {
    const calls = stubFetch((request) =>
      Response.json({ ...queuedJob, status: request.method === "POST" ? "cancelled" : "running" }),
    );

    const read = await executors["yir.get_job"]!({ jobId: "job_1" }, context);
    const cancelled = await executors["yir.cancel_job"]!({ jobId: "job_1" }, context);

    expect(read).toMatchObject({ ok: true, output: { job: { status: "running" } } });
    expect(cancelled).toMatchObject({ ok: true, output: { job: { status: "cancelled" } } });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://gateway.yir.ai/v1/jobs/job_1",
      "POST https://gateway.yir.ai/v1/jobs/job_1/cancel",
    ]);
  });

  it("rejects a dot-segment job id before any request is sent", async () => {
    const calls = stubFetch(() => Response.json(queuedJob));

    const result = await executors["yir.get_job"]!({ jobId: ".." }, context);

    expect(result).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });

  it("does not report a job without its model as a success", async () => {
    stubFetch(() => Response.json({ id: "job_1", status: "running", error: null }));

    const result = await executors["yir.get_job"]!({ jobId: "job_1" }, context);

    expect(result).toMatchObject({ ok: false });
  });
});

describe("yir.list_models", () => {
  it("filters the catalog by kind and keyword", async () => {
    const calls = stubFetch(() =>
      Response.json({
        schema_version: "v1",
        version: "a".repeat(64),
        models: [
          {
            id: "prodia/flux-fast-schnell",
            aliases: ["flux-fast-schnell"],
            locales: { en: { label: "FLUX.1 Schnell", description: "Fast text to image." } },
            operations: [{ operation: "generate_image", input_modes: ["text"] }],
          },
          {
            id: "bytedance/seedance-2.0",
            aliases: [],
            locales: { en: { label: "Seedance 2.0", description: "Video generation." } },
            operations: [
              { operation: "generate_video", input_modes: ["text"] },
              { operation: "generate_video", input_modes: ["image", "reference"] },
            ],
          },
          {
            locales: { en: { label: "Seedance draft without an id" } },
            operations: [{ operation: "generate_video", input_modes: ["text"] }],
          },
        ],
      }),
    );

    const result = await executors["yir.list_models"]!({ kind: "video", query: "seedance" }, context);

    expect(calls[0]!.url).toBe("https://gateway.yir.ai/v1/models?include=parameters");
    expect(result).toMatchObject({
      ok: true,
      output: {
        total: 1,
        models: [
          {
            id: "bytedance/seedance-2.0",
            name: "Seedance 2.0",
            operations: ["generate_video"],
            inputModes: ["text", "image", "reference"],
          },
        ],
      },
    });
  });
});

describe("yir.get_model", () => {
  it("rejects a model id that is not creator/model before any request is sent", async () => {
    const calls = stubFetch(() => Response.json({}));

    const result = await executors["yir.get_model"]!({ modelId: "../jobs/job_1" }, context);

    expect(result).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });

  it("returns the model of the contract view at the same path as the pricing view", async () => {
    const calls = stubFetch(() =>
      Response.json({
        schema_version: "v1",
        schema_ref: "https://yir.ai/schemas/model-contract.json",
        version: "b".repeat(64),
        model: { id: "openai/gpt-image-2", operations: [{ operation: "generate_image" }] },
      }),
    );

    const result = await executors["yir.get_model"]!({ modelId: "openai/gpt-image-2", view: "contract" }, context);

    expect(calls[0]!.url).toBe("https://gateway.yir.ai/v1/models/openai/gpt-image-2?view=contract");
    expect(result).toMatchObject({
      ok: true,
      output: { model: { id: "openai/gpt-image-2", operations: [{ operation: "generate_image" }] } },
    });
  });
});

describe("yir credential validation", () => {
  it("reports an invalid key as an input error", async () => {
    stubFetch(() => yirError(401, "YIR_UNAUTHORIZED", "Invalid API key."));

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "bad-key", values: { apiKey: "bad-key" } },
        { fetcher: fetch, signal: undefined },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("does not accept a successful response that is not a Yir balance", async () => {
    stubFetch(
      () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }),
    );

    await expect(
      credentialValidators.apiKey!(
        { apiKey: "test-yir-key", values: { apiKey: "test-yir-key" } },
        { fetcher: fetch, signal: undefined },
      ),
    ).rejects.toMatchObject({ status: 502 });
  });
});
