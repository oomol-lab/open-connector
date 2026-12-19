import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { imagineartActions } from "./actions.ts";
import { credentialValidators, executors } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "imagineart", displayName: "ImagineArt", grantedScopes: [] },
  metadata: {},
};
const context: ExecutionContext = { getCredential: async () => credential };
const imageInput = { model: "imagineart-2.0", input: { prompt: "A red convertible", aspect_ratio: "16:9" } };
const errorResponse = (status: number, message: string) =>
  Response.json({ status: "error", code: 1000, message }, { status });

beforeEach(() => {
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setDefaultGuardedFetchDnsLookup(null);
});

describe("imagineart", () => {
  it("links generation actions to the polling action", () => {
    for (const name of ["generate_image", "generate_video"]) {
      const action = imagineartActions.find((candidate) => candidate.name === name);
      expect(action?.followUpActions).toEqual(["imagineart.get_generation_status"]);
    }
  });

  it("validates the API key with a model-list request", async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.imagine.art/v1/models");
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      return Response.json({ status: "success", data: [{ id: "imagineart-2.0", type: "image" }] });
    });

    await expect(credentialValidators.apiKey!({ apiKey: "test-key", values: {} }, { fetcher })).resolves.toEqual({
      metadata: { validationEndpoint: "/models" },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports a rejected API key as a connection field error with the ImagineArt message", async () => {
    await expect(
      credentialValidators.apiKey!(
        { apiKey: "invalid-key", values: {} },
        { fetcher: async () => errorResponse(401, "The bearer token passed is invalid") },
      ),
    ).rejects.toMatchObject({ status: 400, code: "invalid_input", message: "The bearer token passed is invalid" });
  });

  it.each([
    ["imagineart.list_models", {}],
    ["imagineart.generate_image", imageInput],
    ["imagineart.generate_video", { model: "kling-4.5", input: { prompt: "Waves" } }],
    ["imagineart.get_generation_status", { id: "gen-1" }],
  ] as const)("asks the caller to reconnect when %s rejects a stored key", async (action, input) => {
    vi.stubGlobal("fetch", async () => errorResponse(401, "The bearer token passed is invalid"));

    await expect(executors[action]!(input, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "The bearer token passed is invalid" },
    });
  });

  it("starts an image generation and returns the pending generation", async () => {
    const output = { status: "success", data: { id: "gen-1", status: "pending" } };
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url.toString()).toBe("https://api.imagine.art/v1/image/generate");
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-key");
      expect(JSON.parse(String(init?.body))).toEqual(imageInput);
      return Response.json(output, { status: 202 });
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["imagineart.generate_image"]!(imageInput, context)).resolves.toEqual({
      ok: true,
      output,
    });
  });

  it("polls a generation status by encoded id", async () => {
    const output = {
      status: "success",
      data: { id: "gen/1", status: "completed", images: [{ url: "https://cdn.example.com/a.png" }] },
    };
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      expect(url.toString()).toBe("https://api.imagine.art/v1/generations/gen%2F1/status");
      return Response.json(output);
    });
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["imagineart.get_generation_status"]!({ id: "gen/1" }, context)).resolves.toEqual({
      ok: true,
      output,
    });
  });

  it("maps out-of-credits to insufficient_credit and a rejected prompt to invalid_input", async () => {
    vi.stubGlobal("fetch", async () => errorResponse(402, "Out of credits"));
    await expect(executors["imagineart.generate_image"]!(imageInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "insufficient_credit", message: "Out of credits" },
    });

    vi.stubGlobal("fetch", async () => errorResponse(451, "Prompt rejected"));
    await expect(executors["imagineart.generate_image"]!(imageInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "Prompt rejected" },
    });
  });

  it.each([
    [400, "invalid_input"],
    [429, "rate_limited"],
    [502, "provider_error"],
  ])("preserves the shared classification for HTTP %i", async (status, code) => {
    vi.stubGlobal("fetch", async () => errorResponse(status, "Request error"));

    await expect(executors["imagineart.generate_image"]!(imageInput, context)).resolves.toMatchObject({
      ok: false,
      error: { code, message: "Request error" },
    });
  });

  it("passes on Retry-After from a rate-limited response", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { status: "error", code: 1000, message: "Too many requests" },
        { status: 429, headers: { "retry-after": "5" } },
      ),
    );

    await expect(executors["imagineart.get_generation_status"]!({ id: "gen-1" }, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "rate_limited", details: { details: { retryAfterSeconds: 5 } } },
    });
  });

  it("does not replay a prompt to another origin on a redirect", async () => {
    const fetcher = vi.fn(
      async (_url: RequestInfo | URL) =>
        new Response(null, { status: 307, headers: { location: "https://example.com/v1/image/generate" } }),
    );
    vi.stubGlobal("fetch", fetcher);

    await expect(executors["imagineart.generate_image"]!(imageInput, context)).resolves.toMatchObject({
      ok: false,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://api.imagine.art/v1/image/generate");
  });
});
