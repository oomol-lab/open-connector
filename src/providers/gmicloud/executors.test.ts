import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-gmicloud-key",
  values: { apiKey: "test-gmicloud-key" },
  profile: { accountId: "api_key", displayName: "GMI Cloud API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

const videoRoot = "https://console.gmicloud.ai/api/v1/ie/requestqueue/apikey";

afterEach(() => {
  setDefaultGuardedFetchDnsLookup(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubFetch(handler: (request: Request) => Response) {
  const calls: Request[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(request);
    return handler(request);
  });
  setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
  return calls;
}

describe("gmicloud executors", () => {
  it("lists models and sends a tool-calling chat completion to the inference API", async () => {
    const toolCall = { id: "call_1", type: "function", function: { name: "weather", arguments: "{}" } };
    const calls = stubFetch((request) =>
      Response.json(
        request.method === "GET"
          ? { object: "list", data: [{ id: "deepseek-ai/DeepSeek-R1" }] }
          : { choices: [{ message: { role: "assistant", content: null, tool_calls: [toolCall] } }] },
      ),
    );
    const input = {
      model: "deepseek-ai/DeepSeek-R1",
      messages: [{ role: "user", content: "Weather?" }],
      tools: [{ type: "function", function: { name: "weather", parameters: { type: "object" } } }],
    };

    const models = await executors["gmicloud.list_models"]!({}, context);
    const completion = await executors["gmicloud.create_chat_completion"]!(input, context);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.gmi-serving.com/v1/models",
      "POST https://api.gmi-serving.com/v1/chat/completions",
    ]);
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer test-gmicloud-key");
    expect(await calls[1]!.json()).toEqual(input);
    expect(models).toMatchObject({ ok: true, output: { data: [{ id: "deepseek-ai/DeepSeek-R1" }] } });
    expect(completion).toMatchObject({ ok: true, output: { choices: [{ message: { tool_calls: [toolCall] } }] } });
  });

  it("waits longer than 30 seconds for a chat completion, directly and through the proxy", async () => {
    vi.useFakeTimers();
    setDefaultGuardedFetchDnsLookup(async () => [{ address: "93.184.216.34", family: 4 }]);
    vi.stubGlobal(
      "fetch",
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(Response.json({ choices: [] })), 60_000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const body = { model: "m", messages: [{ role: "user", content: "Hi" }] };

    const direct = expect(executors["gmicloud.create_chat_completion"]!(body, context)).resolves.toMatchObject({
      ok: true,
    });
    const proxied = expect(
      proxy({ endpoint: "/chat/completions", method: "POST", body }, context),
    ).resolves.toMatchObject({ ok: true });

    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([direct, proxied]);
  });

  it("rejects streaming without calling GMI Cloud", async () => {
    const calls = stubFetch(() => Response.json({}));

    const result = await executors["gmicloud.create_chat_completion"]!(
      { model: "m", messages: [{ role: "user", content: "Hi" }], stream: true },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(calls).toHaveLength(0);
  });

  it("reads video models, submits a request and returns its result", async () => {
    const outcome = { video_url: "https://storage.example.com/video.mp4" };
    const calls = stubFetch((request) => {
      if (request.url === `${videoRoot}/models`) return Response.json({ model_ids: ["Veo3"] });
      if (request.url === `${videoRoot}/models/Veo3`) return Response.json({ model: "Veo3", parameters: [] });
      if (request.method === "POST") return Response.json({ request_id: "req_1", status: "dispatched" });
      return Response.json({ request_id: "req_1", status: "success", outcome });
    });
    const submission = { model: "Veo3", payload: { prompt: "a paper boat", seed: null } };

    await executors["gmicloud.list_video_models"]!({}, context);
    await executors["gmicloud.get_video_model"]!({ model: "Veo3" }, context);
    const submitted = await executors["gmicloud.submit_video_request"]!(submission, context);
    const finished = await executors["gmicloud.get_video_request"]!({ requestId: "req_1" }, context);

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${videoRoot}/models`,
      `GET ${videoRoot}/models/Veo3`,
      `POST ${videoRoot}/requests`,
      `GET ${videoRoot}/requests/req_1`,
    ]);
    expect(calls.every((call) => call.headers.get("authorization") === "Bearer test-gmicloud-key")).toBe(true);
    expect(await calls[2]!.json()).toEqual(submission);
    expect(submitted).toMatchObject({ ok: true, output: { request_id: "req_1", status: "dispatched" } });
    expect(finished).toMatchObject({ ok: true, output: { status: "success", outcome } });
  });

  it("refuses dot segments as a request id", async () => {
    const calls = stubFetch(() => Response.json({}));

    const result = await executors["gmicloud.get_video_request"]!({ requestId: ".." }, context);

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(calls).toHaveLength(0);
  });

  it("maps a rejected key to a field error on connect and to authorization_failed on execution", async () => {
    stubFetch(() => Response.json({ error: { message: "invalid api key" } }, { status: 401 }));

    await expect(credentialValidators.apiKey!({ apiKey: "bad", values: {} }, { fetcher: fetch })).rejects.toMatchObject(
      { status: 400, message: "invalid api key" },
    );
    expect(await executors["gmicloud.list_models"]!({}, context)).toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: "invalid api key" },
    });
  });

  it("reports rate limits and malformed success bodies", async () => {
    stubFetch((request) =>
      request.method === "GET"
        ? Response.json({ error: "slow down" }, { status: 429, headers: { "retry-after": "5" } })
        : Response.json({}),
    );

    expect(await executors["gmicloud.list_video_models"]!({}, context)).toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "slow down" },
    });
    expect(await executors["gmicloud.submit_video_request"]!({ model: "Veo3", payload: {} }, context)).toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  it("proxies requests to the inference API with the Bearer key", async () => {
    const calls = stubFetch(() => Response.json({ data: [] }));

    await proxy({ endpoint: "/models", method: "GET" }, context);

    expect(calls[0]!.url).toBe("https://api.gmi-serving.com/v1/models");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-gmicloud-key");
  });
});
