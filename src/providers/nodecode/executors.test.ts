import type { ExecutionContext, ResolvedCredential } from "../../core/types.ts";

import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultGuardedFetchDnsLookup } from "../../core/guarded-fetch.ts";
import { credentialValidators, executors, proxy } from "./executors.ts";

const credential: Extract<ResolvedCredential, { authType: "api_key" }> = {
  authType: "api_key",
  apiKey: "test-nodecode-key",
  values: { apiKey: "test-nodecode-key" },
  profile: { accountId: "api_key", displayName: "Nodecode API Key", grantedScopes: [] },
  metadata: {},
};

const context: ExecutionContext = {
  getCredential: async () => credential,
};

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

function storingContext(create: (file: File) => Promise<void>): ExecutionContext {
  return {
    ...context,
    transitFiles: {
      create: async (file) => {
        await create(file);
        return {
          fileId: file.name,
          downloadUrl: `https://files.example.com/${file.name}`,
          sizeBytes: file.size,
          name: file.name,
          mimeType: file.type,
        };
      },
    },
  } as ExecutionContext;
}

describe("nodecode executors", () => {
  it("sends a tool-calling chat completion with the Bearer key", async () => {
    const toolCall = { id: "call_1", type: "function", function: { name: "weather", arguments: "{}" } };
    const calls = stubFetch(() =>
      Response.json({ choices: [{ message: { role: "assistant", content: null, tool_calls: [toolCall] } }] }),
    );
    const input = {
      model: "nodecode-cyber-v1",
      messages: [{ role: "user", content: "Weather?" }],
      tools: [{ type: "function", function: { name: "weather", parameters: { type: "object" } } }],
    };

    const completion = await executors["nodecode.create_chat_completion"]!(input, context);

    expect(`${calls[0]!.method} ${calls[0]!.url}`).toBe("POST https://api.nodecode.ai/v1/chat/completions");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer test-nodecode-key");
    expect(await calls[0]!.json()).toEqual(input);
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
    const body = { model: "nodecode-cyber-v1", messages: [{ role: "user", content: "Hi" }] };

    const direct = expect(executors["nodecode.create_chat_completion"]!(body, context)).resolves.toMatchObject({
      ok: true,
    });
    const proxied = expect(
      proxy({ endpoint: "/chat/completions", method: "POST", body }, context),
    ).resolves.toMatchObject({ ok: true });

    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([direct, proxied]);
  });

  it("rejects streaming without calling Nodecode", async () => {
    const calls = stubFetch(() => Response.json({}));

    const result = await executors["nodecode.create_chat_completion"]!(
      { model: "nodecode-cyber-v1", messages: [{ role: "user", content: "Hi" }], stream: true },
      context,
    );

    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(calls).toHaveLength(0);
  });

  it("asks the classifier in its message text and returns the answers as data", async () => {
    const answers = { urgent: { type: "noul", noul: 0.97 } };
    const calls = stubFetch(() =>
      Response.json({ choices: [{ message: { content: JSON.stringify({ answers, usage: {} }) } }] }),
    );
    const input = {
      state: "The server is down.",
      questions: { urgent: { type: "noul", instructions: "Is this urgent?" } },
    };

    const result = await executors["nodecode.classify"]!(input, context);

    const body = (await calls[0]!.json()) as { model: string; messages: { content: string }[] };
    expect(body.model).toBe("nodecode-decide-v1");
    expect(JSON.parse(body.messages[0]!.content)).toEqual(input);
    expect(result).toEqual({ ok: true, output: { answers } });
  });

  it("reports a classifier reply without answers", async () => {
    for (const content of ["", "not JSON", "{}", null]) {
      stubFetch(() => Response.json({ choices: [{ message: { content } }] }));
      expect(await executors["nodecode.classify"]!({ state: "x", questions: {} }, context)).toMatchObject({
        ok: false,
        error: { code: "provider_error" },
      });
    }
  });

  it("stores the generated image and returns a file instead of base64", async () => {
    const calls = stubFetch(() => Response.json({ data: [{ b64_json: Buffer.from("pixels").toString("base64") }] }));
    const stored: string[] = [];
    const storing = storingContext(async (file) => void stored.push(`${file.type} ${await file.text()}`));

    const result = await executors["nodecode.generate_image"]!({ prompt: "a paper boat", seed: 7 }, storing);

    expect(calls[0]!.url).toBe("https://api.nodecode.ai/v1/images/generations");
    expect(await calls[0]!.json()).toEqual({ model: "nodecode-image-v1", prompt: "a paper boat", n: 1, seed: 7 });
    expect(stored).toEqual(["image/png pixels"]);
    expect(result).toMatchObject({
      ok: true,
      output: { downloadUrl: "https://files.example.com/nodecode-image.png", sizeBytes: 6, mimeType: "image/png" },
    });
  });

  it("does not generate an image it has nowhere to store", async () => {
    const calls = stubFetch(() => Response.json({ data: [] }));

    const result = await executors["nodecode.generate_image"]!({ prompt: "a paper boat" }, context);

    expect(result).toMatchObject({ ok: false, error: { message: "Transit file storage is not enabled." } });
    expect(calls).toHaveLength(0);
  });

  it("says the image was generated when storing it fails", async () => {
    stubFetch(() => Response.json({ data: [{ b64_json: "aGk=" }] }));
    const failing = storingContext(() => Promise.reject(new Error("disk full")));

    expect(await executors["nodecode.generate_image"]!({ prompt: "a paper boat" }, failing)).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: "Nodecode generated the image, but it could not be stored" },
    });
  });

  it("checks a key against the usage endpoint", async () => {
    const usage = { object: "usage", plan: null, balance: [{ currency: "usd", micros: 5_000_000 }], pays: "balance" };
    const calls = stubFetch(() => Response.json(usage));

    const validated = await credentialValidators.apiKey!({ apiKey: "good", values: {} }, { fetcher: fetch });

    expect(validated).toMatchObject({ profile: { displayName: "Nodecode API Key" } });
    expect(calls[0]!.url).toBe("https://api.nodecode.ai/v1/usage");
    expect(await executors["nodecode.get_usage"]!({}, context)).toEqual({ ok: true, output: usage });
  });

  it("maps a rejected key to a field error on connect and to authorization_failed on execution", async () => {
    const error = { type: "authentication_error", message: "Invalid or missing API key.", code: "invalid_api_key" };
    stubFetch(() => Response.json({ error }, { status: 401 }));

    await expect(credentialValidators.apiKey!({ apiKey: "bad", values: {} }, { fetcher: fetch })).rejects.toMatchObject(
      { status: 400, message: error.message },
    );
    expect(await executors["nodecode.get_usage"]!({}, context)).toMatchObject({
      ok: false,
      error: { code: "authorization_failed", message: error.message },
    });
  });

  it("does not blame the key for a refusal that is about the account", async () => {
    const error = { type: "permission_error", message: "Not on this plan.", code: "model_not_free" };
    stubFetch(() => Response.json({ error }, { status: 403 }));

    await expect(credentialValidators.apiKey!({ apiKey: "k", values: {} }, { fetcher: fetch })).rejects.toMatchObject({
      status: 403,
      code: "provider_error",
    });
    expect(await executors["nodecode.get_usage"]!({}, context)).toMatchObject({
      ok: false,
      error: { code: "provider_error", message: error.message },
    });
  });

  it("reports rate limits and malformed success bodies", async () => {
    stubFetch((request) =>
      request.url.endsWith("/models")
        ? Response.json({ error: { message: "slow down" } }, { status: 429, headers: { "retry-after": "5" } })
        : Response.json({}),
    );

    expect(await executors["nodecode.list_models"]!({}, context)).toMatchObject({
      ok: false,
      error: { code: "rate_limited", message: "slow down" },
    });
    expect(
      await executors["nodecode.generate_image"]!(
        { prompt: "x" },
        storingContext(async () => {}),
      ),
    ).toMatchObject({ ok: false, error: { code: "provider_error" } });
  });
});
