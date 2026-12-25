import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { validateActionInput } from "../../core/validation.ts";
import { studiorouterActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-studiorouter-key",
  values: { apiKey: "test-studiorouter-key" },
  profile: { accountId: "api_key", displayName: "Studio Router API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

const queuedJob = {
  id: "job_1",
  object: "image",
  status: "queued",
  model: "muse-image-2",
  mode: "text_to_image",
  provider: null,
  output: [],
  error: null,
  estimated_cost_usd: 0.005,
  cost_usd: null,
};

const imageRequest = { model: "muse-image-2", prompt: "a paper boat" };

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

function apiError(status: number, code: string, message: string, headers?: Record<string, string>): Response {
  return Response.json({ error: { code, message } }, { status, headers });
}

describe("studiorouter.create_job", () => {
  it("rejects oversized label sets and keys that would otherwise pass record validation", () => {
    const action = studiorouterActions.find((action) => action.name === "create_job")!;
    const accepts = (metadata: Record<string, string>) =>
      validateActionInput(action, { ...imageRequest, metadata }).valid;
    const labels = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [String(i), "ok"]));
    expect(accepts(labels)).toBe(true);
    expect(accepts({ ...labels, extra: "too many" })).toBe(false);
    expect(accepts({ ["x".repeat(41)]: "too long" })).toBe(false);
  });

  it("preserves provider order, numeric fallback, project lists and labels on the wire", async () => {
    const routing = { provider: ["first", "second"], fallback: 0 };
    const labels = { project: ["one", "two"], metadata: { batch: "42" } };
    const calls = stubFetch((request) =>
      Response.json(
        request.url.endsWith("/estimate")
          ? { estimated_cost_usd: 0, hold_usd: 0 }
          : { ...queuedJob, metadata: labels.metadata },
      ),
    );
    await executors["studiorouter.estimate_cost"]!({ ...imageRequest, ...routing }, context);
    const result = await executors["studiorouter.create_job"]!({ ...imageRequest, ...routing, ...labels }, context);
    expect(await calls[0]!.json()).toMatchObject(routing);
    expect(await calls[1]!.json()).toMatchObject({ ...routing, ...labels });
    expect(result).toMatchObject({ ok: true, output: { job: { metadata: labels.metadata } } });
  });

  it("posts the generation with the bearer key and the caller's idempotency key", async () => {
    const calls = stubFetch(() => Response.json(queuedJob, { status: 202 }));

    const result = await executors["studiorouter.create_job"]!(
      {
        model: "wan-3.0",
        prompt: "the kite climbs",
        inputs: { image: "https://example.com/kite.png" },
        options: { duration: 8 },
        fallback: true,
        project: "Kites",
        webhookUrl: "https://example.com/hook",
        idempotencyKey: "request-1",
      },
      context,
    );

    expect(result).toMatchObject({ ok: true, output: { job: { id: "job_1", status: "queued" } } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://api.studiorouter.com/v1/generations");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-studiorouter-key");
    expect(calls[0]!.headers.get("idempotency-key")).toBe("request-1");
    expect(await calls[0]!.json()).toEqual({
      model: "wan-3.0",
      prompt: "the kite climbs",
      inputs: { image: "https://example.com/kite.png" },
      options: { duration: 8 },
      fallback: true,
      project: "Kites",
      webhook_url: "https://example.com/hook",
    });
  });

  it.each([
    ["a lost connection", () => Promise.reject(new TypeError("fetch failed"))],
    ["a server error", () => apiError(500, "internal_error", "Something went wrong.")],
    ["an unreadable success", () => new Response("<html></html>", { status: 202 })],
  ])("returns the generated idempotency key after %s", async (_name, handler) => {
    const calls = stubFetch(handler);

    const result = await executors["studiorouter.create_job"]!(imageRequest, context);

    const idempotencyKey = calls[0]!.headers.get("idempotency-key");
    expect(idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: expect.stringContaining(idempotencyKey!),
        details: { details: { idempotencyKey } },
      },
    });
  });

  it("does not suggest a retry with the same key when the request was refused", async () => {
    stubFetch(() => apiError(400, "invalid_request", "`options.duration` is from 4 to 30."));

    const result = await executors["studiorouter.create_job"]!(imageRequest, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "invalid_request: `options.duration` is from 4 to 30." },
    });
  });

  it.each([
    ["an empty balance", 402, "insufficient_credits"],
    ["a key that reached its spending limit", 403, "key_spend_limit"],
  ])("maps %s to insufficient_credit", async (_name, status, code) => {
    stubFetch(() => apiError(status, code, "Not enough credit."));

    const result = await executors["studiorouter.create_job"]!(imageRequest, context);

    expect(result).toMatchObject({ ok: false, error: { code: "insufficient_credit" } });
  });

  it("reports a frozen account as a provider error rather than a credential failure", async () => {
    stubFetch(() => apiError(403, "account_frozen", "This account is frozen."));

    const result = await executors["studiorouter.create_job"]!(imageRequest, context);

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error", details: { status: 403 } } });
  });

  it("keeps the retry delay of a rate-limited request", async () => {
    stubFetch(() => apiError(429, "rate_limited", "Slow down.", { "retry-after": "60" }));

    const result = await executors["studiorouter.create_job"]!(imageRequest, context);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 60 } } },
    });
  });
});

describe("studiorouter.estimate_cost", () => {
  it("sends inputs and options even when the caller gave none", async () => {
    const calls = stubFetch(() => Response.json({ ...imageRequest, estimated_cost_usd: 0.005, hold_usd: 0.005 }));

    const result = await executors["studiorouter.estimate_cost"]!(imageRequest, context);

    expect(result).toMatchObject({ ok: true, output: { estimate: { estimated_cost_usd: 0.005 } } });
    expect(calls[0]!.url).toBe("https://api.studiorouter.com/v1/estimate");
    expect(calls[0]!.headers.has("idempotency-key")).toBe(false);
    expect(await calls[0]!.json()).toEqual({ ...imageRequest, inputs: {}, options: {} });
  });
});

describe("studiorouter.get_job", () => {
  it("passes the wait on to the API", async () => {
    const calls = stubFetch(() => Response.json(queuedJob));

    const result = await executors["studiorouter.get_job"]!({ jobId: "job_1", waitSeconds: 20 }, context);

    expect(result).toMatchObject({ ok: true, output: { job: { status: "queued" } } });
    expect(calls[0]!.url).toBe("https://api.studiorouter.com/v1/jobs/job_1?wait=20");
  });

  it("rejects a dot-segment job id before any request is sent", async () => {
    const calls = stubFetch(() => Response.json(queuedJob));

    const result = await executors["studiorouter.get_job"]!({ jobId: ".." }, context);

    expect(result).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });
});

describe("studiorouter.list_models", () => {
  it("filters by type through the API and by keyword locally", async () => {
    const calls = stubFetch(() =>
      Response.json({
        data: [
          {
            id: "wan-3.0",
            name: "Wan 3.0",
            creator: "Alibaba",
            type: "video",
            description: "Video with native audio.",
            modes: [{ mode: "text" }, { mode: "first_frame" }],
          },
          {
            id: "bytedance-video-upscaler",
            name: "ByteDance Video Upscaler",
            creator: "ByteDance",
            type: "video",
            description: "Upscales a video.",
            modes: [{ mode: "upscale" }],
          },
        ],
      }),
    );

    const result = await executors["studiorouter.list_models"]!(
      { type: "video", query: "Alibaba first_frame" },
      context,
    );

    expect(calls[0]!.url).toBe("https://api.studiorouter.com/v1/models?type=video");
    expect(result).toEqual({
      ok: true,
      output: {
        models: [
          {
            id: "wan-3.0",
            name: "Wan 3.0",
            creator: "Alibaba",
            type: "video",
            description: "Video with native audio.",
            modes: ["text", "first_frame"],
          },
        ],
      },
    });
  });
});

describe("studiorouter credential validation", () => {
  const validate = () =>
    credentialValidators.apiKey!(
      { apiKey: "test-studiorouter-key", values: { apiKey: "test-studiorouter-key" } },
      { fetcher: fetch, signal: undefined },
    );

  it("checks the key against the balance endpoint", async () => {
    const calls = stubFetch(() => Response.json({ balance_usd: 5, held_usd: 0, spent_usd: 0 }));

    await expect(validate()).resolves.toEqual({
      profile: { displayName: "Studio Router API Key" },
      metadata: { validationEndpoint: "/v1/balance" },
    });
    expect(calls[0]!.url).toBe("https://api.studiorouter.com/v1/balance");
  });

  it("reports an invalid key as an input error", async () => {
    stubFetch(() => apiError(401, "unauthorized", "Send your API key."));

    await expect(validate()).rejects.toMatchObject({ status: 400 });
  });

  it("does not accept a successful response that is not a balance", async () => {
    stubFetch(() => Response.json({}));

    await expect(validate()).rejects.toMatchObject({ status: 502 });
  });
});
