import type { ExecutionContext, ResolvedCredential } from "../core/types.ts";
import type { ProviderActionHandlers, ProviderActionSources } from "./provider-executors.ts";

import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { withProviderNetworkPolicy } from "../core/provider-network-policy.ts";
import { isPrivateNetworkAccessAllowed } from "../core/request.ts";
import {
  defineOAuthProviderExecutors,
  defineProviderExecutors,
  mapProviderActionSources,
} from "./provider-executors.ts";
import { downloadUploadSource, uploadProviderUrlToTransitFile } from "./provider-files.ts";
import {
  createProviderProxyUrl,
  defineProviderProxy,
  providerProxyEndpointPrefixes,
  readProviderProxyErrorMessage,
  readProviderProxyResponse,
} from "./provider-proxy.ts";
import {
  createProviderTimeout,
  isAbortLikeError,
  isAbortSignalError,
  providerFetch,
  providerInputError,
  ProviderRequestError,
  providerResponseError,
  readProviderErrorTextBody,
  readProviderJson,
  requiredInputString,
  requiredResponseRecord,
  runProviderRequest,
  toProviderExecutionError,
} from "./provider-runtime.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ProviderRequestError", () => {
  it("restricts explicit codes to the provider vocabulary", () => {
    expectTypeOf<ConstructorParameters<typeof ProviderRequestError>[3]>().toEqualTypeOf<
      "authorization_failed" | "insufficient_credit" | "invalid_input" | "provider_error" | "rate_limited" | undefined
    >();
    expectTypeOf<ProviderRequestError["code"]>().toEqualTypeOf<ConstructorParameters<typeof ProviderRequestError>[3]>();
  });
});

describe("toProviderExecutionError", () => {
  it("prefers an explicit provider error code over status inference", () => {
    expect(
      toProviderExecutionError(
        new ProviderRequestError(402, "Provider credit exhausted", { balance: 0 }, "insufficient_credit"),
        "failed",
      ),
    ).toMatchObject({
      error: {
        code: "insufficient_credit",
        message: "Provider credit exhausted",
        details: { status: 402, details: { balance: 0 } },
      },
    });
  });

  it("refines a generic provider error at an upstream rate limit without overriding a specific code", () => {
    expect(
      toProviderExecutionError(new ProviderRequestError(429, "Slow down", undefined, "provider_error"), "failed"),
    ).toMatchObject({
      error: { code: "rate_limited", message: "Slow down", details: { status: 429 } },
    });
    expect(
      toProviderExecutionError(
        new ProviderRequestError(429, "Credits exhausted", undefined, "insufficient_credit"),
        "failed",
      ).error?.code,
    ).toBe("insufficient_credit");
    expect(
      toProviderExecutionError(new ProviderRequestError(401, "Keyless request", undefined, "provider_error"), "failed")
        .error?.code,
    ).toBe("provider_error");
  });

  it("infers insufficient_credit from a bare upstream 402", () => {
    expect(toProviderExecutionError(new ProviderRequestError(402, "Payment required"), "failed")).toMatchObject({
      error: { code: "insufficient_credit", message: "Payment required", details: { status: 402 } },
    });
    expect(
      toProviderExecutionError(new ProviderRequestError(402, "Payment required", undefined, "provider_error"), "failed")
        .error?.code,
    ).toBe("insufficient_credit");
    expect(
      toProviderExecutionError(new ProviderRequestError(402, "Payment required", undefined, "invalid_input"), "failed")
        .error?.code,
    ).toBe("invalid_input");
  });

  it("maps an upstream redirect status to a provider error rather than invalid input", () => {
    expect(toProviderExecutionError(new ProviderRequestError(302, "redirected"), "failed").error?.code).toBe(
      "provider_error",
    );
    expect(toProviderExecutionError(new ProviderRequestError(404, "missing"), "failed").error?.code).toBe(
      "invalid_input",
    );
  });

  it("maps unknown exceptions to a generic internal error", () => {
    expect(toProviderExecutionError(new Error("secret provider response"), "Provider request failed.")).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message: "Provider request failed.",
      },
    });
  });
});

describe("readProviderJson", () => {
  it("includes bounded non-ok response text in provider errors", async () => {
    await expect(readProviderJson(new Response('{"error":"nope"}', { status: 400 }), "provider")).rejects.toMatchObject(
      {
        status: 400,
        message: '{"error":"nope"}',
      },
    );
  });

  it("does not read unbounded non-ok response bodies", async () => {
    await expect(
      readProviderJson(new Response("x".repeat(65 * 1024), { status: 500 }), "provider"),
    ).rejects.toMatchObject({
      status: 500,
      message: "provider request failed",
    });
  });
});

describe("readProviderProxyResponse", () => {
  it.each(["hello", "中文 café", '{"value":1}', "�"])(
    "preserves valid UTF-8 without Content-Type as text: %s",
    async (data) => {
      const result = await readProviderProxyResponse(new Response(new TextEncoder().encode(data)));
      expect(result.data).toBe(data);
      expect(result).not.toHaveProperty("bodyEncoding");
    },
  );

  it("preserves binary bytes without Content-Type", async () => {
    const bytes = new Uint8Array([0xff, 0x80]);
    const result = await readProviderProxyResponse(new Response(bytes));
    expect(result.bodyEncoding).toBe("base64");
    expect(Buffer.from(result.data as string, "base64")).toEqual(Buffer.from(bytes));
  });

  it.each(["application/x-ndjson", "Application/X-Ndjson; charset=utf-8"])(
    "preserves NDJSON text for %s",
    async (contentType) => {
      const data = '{"value":"中文"}\n{"value":2}\n';
      const result = await readProviderProxyResponse(new Response(data, { headers: { "content-type": contentType } }));
      expect(result.data).toBe(data);
      expect(result).not.toHaveProperty("bodyEncoding");
    },
  );

  it.each(["application/json", "Application/Problem+Json; charset=utf-8"])(
    "parses JSON media types for %s",
    async (contentType) => {
      const result = await readProviderProxyResponse(
        new Response('{"value":1}', { headers: { "content-type": contentType } }),
      );
      expect(result.data).toEqual({ value: 1 });
    },
  );

  it.each([
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Application/Vnd.Openxmlformats-Officedocument.Wordprocessingml.Document ; charset=binary",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ])("preserves binary OpenXML bytes for %s", async (contentType) => {
    // Synthetic ZIP-like bytes with invalid UTF-8, not a real Office document.
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80, 0xc3, 0x28]);
    const headers = { "content-type": contentType, "x-request-id": "synthetic-download" };

    const result = await readProviderProxyResponse(new Response(bytes, { status: 206, headers }));

    expect(result).toEqual({ status: 206, headers, bodyEncoding: "base64", data: expect.any(String) });
    expect(Buffer.from(result.data as string, "base64")).toEqual(Buffer.from(bytes));
  });

  it.each([
    "Application/XML ; charset=UTF-8",
    "application/xml-external-parsed-entity; charset=UTF-8",
    "Application/XML-DTD ; charset=UTF-8",
    "Image/SVG+XML ; charset=UTF-8",
  ])("keeps XML responses as text for %s", async (contentType) => {
    const data = "<root>café</root>";
    const headers = { "content-type": contentType };

    await expect(readProviderProxyResponse(new Response(data, { headers }))).resolves.toEqual({
      status: 200,
      headers,
      data,
    });
  });
});

describe("readProviderProxyErrorMessage", () => {
  it("keeps a bounded proxy error body", async () => {
    await expect(
      readProviderProxyErrorMessage(new Response('{"error":"nope"}', { status: 502 }), "provider request failed"),
    ).resolves.toBe('{"error":"nope"}');
  });

  it("falls back when the proxy error body exceeds the shared error cap", async () => {
    await expect(
      readProviderProxyErrorMessage(new Response("x".repeat(65 * 1024), { status: 502 }), "provider request failed"),
    ).resolves.toBe("provider request failed");
  });
});

/** A response whose body fails as soon as it is read. */
function abortingErrorResponse(): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new DOMException("The operation was aborted.", "AbortError"));
      },
    }),
    { status: 502 },
  );
}

describe("readProviderErrorTextBody", () => {
  it("rethrows an abort raised while reading an error body", async () => {
    await expect(readProviderErrorTextBody(abortingErrorResponse(), "provider error response")).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("keeps swallowing a non-abort read failure", async () => {
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("stream broken"));
        },
      }),
      { status: 502 },
    );

    await expect(readProviderErrorTextBody(response, "provider error response")).resolves.toBe("");
  });

  it("reports a timeout when reading an error body is aborted", async () => {
    await expect(
      runProviderRequest({ label: "provider" }, async () => readProviderJson(abortingErrorResponse(), "provider")),
    ).rejects.toMatchObject({ status: 504, message: "provider request timed out" });
  });
});

describe("uploadProviderUrlToTransitFile", () => {
  it("maps an aborted transit download to a timeout", async () => {
    const fetcher = vi.fn(async () => {
      throw new DOMException("The operation was aborted.", "AbortError");
    });

    await expect(
      uploadProviderUrlToTransitFile(
        { url: "https://files.example.com/report.pdf", name: "report.pdf", source: "Example" },
        { fetcher, transitFiles: { maxBytes: 1024 } as never, signal: undefined },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Example transit download timed out" });
  });

  it("maps an abort raised while reading the transit body to a timeout", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new DOMException("The operation was aborted.", "AbortError"));
            },
          }),
          { status: 200 },
        ),
    );

    await expect(
      uploadProviderUrlToTransitFile(
        { url: "https://files.example.com/report.pdf", name: "report.pdf", source: "Example" },
        { fetcher, transitFiles: { maxBytes: 1024 } as never, signal: undefined },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Example transit download timed out" });
  });

  it("maps a custom abort reason from an error-body read to a timeout", async () => {
    const reason = new Error("runtime shutting down");
    const controller = new AbortController();
    controller.abort(reason);
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(streamController) {
              streamController.error(reason);
            },
          }),
          { status: 500 },
        ),
    );

    await expect(
      uploadProviderUrlToTransitFile(
        { url: "https://files.example.com/report.pdf", name: "report.pdf", source: "Example" },
        { fetcher, transitFiles: { maxBytes: 1024 } as never, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ status: 504, message: "Example transit download timed out" });
  });

  it("cancels a pending error-body read through the caller signal", async () => {
    const reason = new Error("runtime shutting down");
    const controller = new AbortController();
    const reading = Promise.withResolvers<void>();
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              reading.resolve();
            },
          }),
          { status: 500 },
        ),
    );
    const pending = uploadProviderUrlToTransitFile(
      { url: "https://files.example.com/report.pdf", name: "report.pdf", source: "Example" },
      { fetcher, transitFiles: { maxBytes: 1024 } as never, signal: controller.signal },
    );

    await reading.promise;
    controller.abort(reason);

    await expect(pending).rejects.toMatchObject({ status: 504, message: "Example transit download timed out" });
  }, 1_000);

  it("aborts the transit body read through the caller signal", async () => {
    const controller = new AbortController();
    const reading = Promise.withResolvers<void>();
    const fetcher = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              reading.resolve();
            },
          }),
          { status: 200 },
        ),
    );
    const pending = uploadProviderUrlToTransitFile(
      { url: "https://files.example.com/report.pdf", name: "report.pdf", source: "Example" },
      { fetcher, transitFiles: { maxBytes: 1024 } as never, signal: controller.signal },
    );

    await reading.promise;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ status: 504, message: "Example transit download timed out" });
  }, 1_000);
});

describe("defineProviderExecutors", () => {
  it("uses a provider-specific error mapper when configured", async () => {
    const executors = defineProviderExecutors({
      service: "test_service",
      handlers: {
        async probe() {
          throw new Error("provider-specific failure");
        },
      },
      createContext: () => ({}),
      mapError: () => ({
        ok: false,
        error: {
          code: "rate_limited",
          message: "provider quota exhausted",
        },
      }),
    });

    await expect(executors["test_service.probe"]!({}, executionContext)).resolves.toEqual({
      ok: false,
      error: {
        code: "rate_limited",
        message: "provider quota exhausted",
      },
    });
  });

  it("passes provider-owned OAuth secret state to handlers", async () => {
    const executors = defineOAuthProviderExecutors("test_service", {
      async probe(_input, context) {
        return context.providerSecret;
      },
    });
    const context: ExecutionContext = {
      getCredential: async () => ({
        authType: "oauth2",
        accessToken: "access-token",
        tokenType: "Bearer",
        providerSecret: { userGrant: { accessToken: "user-access" } },
        profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
        metadata: {},
      }),
    };

    await expect(executors["test_service.probe"]!({}, context)).resolves.toMatchObject({
      ok: true,
      output: { userGrant: { accessToken: "user-access" } },
    });
  });
});

describe("provider action contracts", () => {
  it("maps every configured action to a handler", async () => {
    const sources: ProviderActionSources<"mqtt", number> = {
      publish_message: 1,
      receive_messages: 2,
    };
    const handlers: ProviderActionHandlers<"mqtt", () => Promise<number>> = mapProviderActionSources(
      "mqtt",
      sources,
      (_name, value) => async () => value,
    );

    await expect(handlers.publish_message()).resolves.toBe(1);
    await expect(handlers.receive_messages()).resolves.toBe(2);
  });
});

describe("createProviderTimeout", () => {
  it("times out after 30 seconds unless a budget is passed", () => {
    vi.useFakeTimers();
    try {
      const timeout = createProviderTimeout(undefined);
      vi.advanceTimersByTime(29_999);
      expect(timeout.didTimeout()).toBe(false);
      expect(timeout.signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(timeout.didTimeout()).toBe(true);
      expect(timeout.signal.aborted).toBe(true);
      timeout.cleanup();

      const custom = createProviderTimeout(undefined, 5);
      vi.advanceTimersByTime(5);
      expect(custom.didTimeout()).toBe(true);
      custom.cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  it("inherits an already-aborted parent signal", () => {
    const parent = new AbortController();
    parent.abort(new Error("cancelled"));

    const timeout = createProviderTimeout(parent.signal, 60_000);
    try {
      expect(timeout.signal.aborted).toBe(true);
      expect(timeout.signal.reason).toBe(parent.signal.reason);
      expect(timeout.didTimeout()).toBe(false);
    } finally {
      timeout.cleanup();
    }
  });
});

describe("providerInputError and providerResponseError", () => {
  it("bind the two statuses providers map input and upstream failures to", () => {
    const input = providerInputError("name is required.");
    expect(input).toBeInstanceOf(ProviderRequestError);
    expect(input.status).toBe(400);
    expect(input.message).toBe("name is required.");
    expect(toProviderExecutionError(input, "fallback").error?.code).toBe("invalid_input");

    const response = providerResponseError("payload must be an object");
    expect(response.status).toBe(502);
    expect(response.message).toBe("payload must be an object");
    expect(toProviderExecutionError(response, "fallback").error?.code).toBe("provider_error");
  });
});

describe("requiredInputString and requiredResponseRecord", () => {
  it("bind the shared cast helpers to the 400 and 502 provider errors", () => {
    expect(requiredInputString(" x ", "name")).toBe("x");
    const missing = (() => {
      try {
        requiredInputString("", "name");
      } catch (error) {
        return error;
      }
    })() as ProviderRequestError;
    expect(missing).toBeInstanceOf(ProviderRequestError);
    expect(missing.status).toBe(400);
    expect(missing.message).toBe("name is required.");

    expect(requiredResponseRecord({ id: 1 }, "payload")).toEqual({ id: 1 });
    const malformed = (() => {
      try {
        requiredResponseRecord([], "payload");
      } catch (error) {
        return error;
      }
    })() as ProviderRequestError;
    expect(malformed.status).toBe(502);
    expect(malformed.message).toBe("payload must be an object");
  });
});

describe("isAbortLikeError", () => {
  it("accepts AbortError and the TimeoutError raised by AbortSignal.timeout()", () => {
    expect(isAbortLikeError(new DOMException("aborted", "AbortError"))).toBe(true);
    expect(isAbortLikeError(new DOMException("timed out", "TimeoutError"))).toBe(true);
    expect(isAbortLikeError(AbortSignal.abort().reason)).toBe(true);
  });

  it("recognizes the reason an AbortSignal.timeout() signal aborts with", async () => {
    const signal = AbortSignal.timeout(1);
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    expect((signal.reason as Error).name).toBe("TimeoutError");
    expect(isAbortLikeError(signal.reason)).toBe(true);
  });

  it("rejects other errors and non-error values", () => {
    expect(isAbortLikeError(new Error("connection reset"))).toBe(false);
    expect(isAbortLikeError(new TypeError("fetch failed"))).toBe(false);
    expect(isAbortLikeError({ name: "AbortError" })).toBe(false);
    expect(isAbortLikeError(undefined)).toBe(false);
  });
});

describe("runProviderRequest", () => {
  it("returns the request result and passes ProviderRequestError through untouched", async () => {
    await expect(runProviderRequest({ label: "Skio" }, async () => "ok")).resolves.toBe("ok");

    const inner = new ProviderRequestError(404, "not found", { id: 1 });
    await expect(runProviderRequest({ label: "Skio" }, async () => Promise.reject(inner))).rejects.toBe(inner);
  });

  it("maps AbortError, TimeoutError and a fired timeout to 504 with the provider label", async () => {
    for (const reason of [new DOMException("aborted", "AbortError"), new DOMException("timed out", "TimeoutError")]) {
      const error = await runProviderRequest({ label: "Skio" }, async () => Promise.reject(reason)).catch((e) => e);
      expect(error).toBeInstanceOf(ProviderRequestError);
      expect(error.status).toBe(504);
      expect(error.message).toBe("Skio request timed out");
    }

    const timedOut = await runProviderRequest(
      { label: "Skio", timeoutMs: 5 },
      (signal) =>
        new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted by test")))),
    ).catch((e) => e);
    expect(timedOut.status).toBe(504);
    expect(timedOut.message).toBe("Skio request timed out");
  });

  it("maps every other failure to 502 and keeps the Error message", async () => {
    const withMessage = await runProviderRequest({ label: "Skio" }, async () =>
      Promise.reject(new Error("boom")),
    ).catch((e) => e);
    expect(withMessage.status).toBe(502);
    expect(withMessage.message).toBe("Skio request failed: boom");
    expect(withMessage.details).toBeUndefined();

    const nonError = await runProviderRequest({ label: "Skio" }, async () => Promise.reject("boom")).catch((e) => e);
    expect(nonError.status).toBe(502);
    expect(nonError.message).toBe("Skio request failed");
  });

  it("forwards the caller signal and clears the timer", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const seen: AbortSignal[] = [];
      const pending = runProviderRequest({ label: "Skio", signal: controller.signal }, (signal) => {
        seen.push(signal);
        return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      });
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();
      const error = await pending.catch((e) => e);
      expect(error.status).toBe(504);
      expect(seen[0]?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps a caller abort with a custom reason to 504", async () => {
    const controller = new AbortController();
    const pending = runProviderRequest({ label: "Skio", signal: controller.signal }, (signal) => {
      return new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    });
    controller.abort(new Error("cancelled by caller"));
    const error = await pending.catch((e) => e);
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error.status).toBe(504);
    expect(error.message).toBe("Skio request timed out");
  });
});

describe("isAbortSignalError", () => {
  it("accepts both AbortError rejections and the signal's own abort reason", () => {
    expect(isAbortSignalError(AbortSignal.abort(), new DOMException("aborted", "AbortError"))).toBe(true);

    const cancelled = AbortSignal.abort(new Error("cancelled"));
    expect(isAbortSignalError(cancelled, cancelled.reason)).toBe(true);
  });

  it("rejects errors that did not come from the aborted signal", () => {
    const pending = new AbortController().signal;
    expect(isAbortSignalError(pending, new DOMException("aborted", "AbortError"))).toBe(false);
    expect(isAbortSignalError(AbortSignal.abort(new Error("cancelled")), new Error("connection reset"))).toBe(false);
  });
});

describe("createProviderProxyUrl", () => {
  it("rejects endpoints that can escape the provider origin", () => {
    for (const endpoint of [
      "/https://evil.example/steal",
      "/https:///evil.example/",
      "/http://169.254.169.254/latest/meta-data/",
      "/http:/169.254.169.254/",
    ]) {
      expect(() => createProviderProxyUrl("https://api.example.com/v1/", endpoint)).toThrow(
        "endpoint must be a relative path",
      );
    }
  });

  it("joins normal endpoints below an API path prefix", () => {
    expect(createProviderProxyUrl("https://api.example.com/v1/", "/items").toString()).toBe(
      "https://api.example.com/v1/items",
    );
  });

  it("keeps a colon-suffixed literal segment below the base instead of parsing it as a scheme", () => {
    expect(createProviderProxyUrl("https://api.example.com/v1/", "/groups:batchDelete").toString()).toBe(
      "https://api.example.com/v1/groups:batchDelete",
    );
  });

  it("rejects encoded traversal that a path-prefixed base URL and an endpoint prefix check would both miss", () => {
    const allowed = providerProxyEndpointPrefixes("/api");
    for (const endpoint of ["/api/..%2F..%2F..%2Fv3/users", "/api/..%2f..%2fv3", "/api/%2e%2e%2Fv3", "/api/..%5Cv3"]) {
      expect(allowed(endpoint)).toBe(true);
      expect(() => createProviderProxyUrl("https://rancher.example.com/k8s/clusters/c-1/", endpoint)).toThrow(
        "endpoint must not contain path traversal segments",
      );
    }
  });

  it("rejects encoded traversal and malformed encoding in allowed absolute endpoints", () => {
    const origins = ["https://uploads.example.com"];
    for (const endpoint of [
      "https://uploads.example.com/files/..%2F..%2Fadmin",
      "https://uploads.example.com/files/%zz",
    ]) {
      expect(() => createProviderProxyUrl("https://api.example.com/v1/", endpoint, undefined, origins)).toThrow(
        "endpoint must not contain path traversal segments",
      );
    }
  });

  it("keeps an encoded slash inside a legitimate segment verbatim", () => {
    expect(
      createProviderProxyUrl("https://gitlab.example.com/api/v4/", "/projects/group%2Fproject/issues").toString(),
    ).toBe("https://gitlab.example.com/api/v4/projects/group%2Fproject/issues");
  });

  it("keeps a scheme-like segment with an authority below the base instead of switching origin", () => {
    expect(createProviderProxyUrl("https://api.example.com/v1/", "/custom://evil.example/x").toString()).toBe(
      "https://api.example.com/v1/custom://evil.example/x",
    );
  });
});

const apiKeyCredential: ResolvedCredential = {
  authType: "api_key",
  apiKey: "test-key",
  values: {},
  profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
  metadata: {},
};

const executionContext: ExecutionContext = {
  getCredential: async () => apiKeyCredential,
};

function stubFetchSequence(responses: Response[]): Array<{ url: string; init: RequestInit | undefined }> {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init });
    const response = responses.shift();
    if (!response) {
      throw new Error("unexpected extra request");
    }
    return response;
  });
  return calls;
}

describe("defineProviderProxy per-connection transport", () => {
  function jsonTransport(...responses: Response[]): ReturnType<typeof vi.fn<typeof fetch>> {
    return vi.fn<typeof fetch>(async () => responses.shift() ?? new Response("{}", { status: 200 }));
  }

  it("sends the request and auth through the transport the connection selects", async () => {
    const platformCalls = stubFetchSequence([]);
    const transport = jsonTransport();
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      transport: async () => transport,
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(true);
    expect(platformCalls).toHaveLength(0);
    expect(String(transport.mock.calls[0]![0])).toBe("https://api.example.com/v1/items");
    expect(new Headers(transport.mock.calls[0]![1]!.headers).has("authorization")).toBe(true);
  });

  it("fills missing proxy headers while preserving caller headers and authentication", async () => {
    const transport = jsonTransport();
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/",
      auth: { type: "bearer" },
      defaultHeaders: { "accept": "application/json", "authorization": "fallback", "x-version": "2" },
      transport: async () => transport,
    });

    await proxy({ method: "GET", endpoint: "/items", headers: { Accept: "text/plain" } }, executionContext);

    const headers = new Headers(transport.mock.calls[0]![1]!.headers);
    expect(headers.get("accept")).toBe("text/plain");
    expect(headers.get("authorization")).toBe("Bearer test-key");
    expect(headers.get("x-version")).toBe("2");
  });

  it("falls back to the shared egress fetch when the connection selects none", async () => {
    const platformCalls = stubFetchSequence([new Response("{}", { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      transport: async () => undefined,
    });

    await expect(proxy({ method: "GET", endpoint: "/items" }, executionContext)).resolves.toMatchObject({ ok: true });
    expect(platformCalls).toHaveLength(1);
  });

  it("keeps the egress guard over the transport, including redirects", async () => {
    const transport = jsonTransport(new Response(null, { status: 302, headers: { location: "http://10.0.0.5/" } }));
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      transport: async () => transport,
    });
    const privateProxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "http://10.0.0.5/",
      auth: { type: "bearer" },
      transport: async () => transport,
    });

    const redirected = await proxy({ method: "GET", endpoint: "/items" }, executionContext);
    const direct = await privateProxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(redirected).toMatchObject({ ok: false, error: { message: expect.stringContaining("private or reserved") } });
    expect(direct).toMatchObject({ ok: false, error: { message: expect.stringContaining("private or reserved") } });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("applies the private-network opt-in to the transport", async () => {
    const transport = jsonTransport();
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "http://10.0.0.5/",
      auth: { type: "bearer" },
      allowPrivateNetwork: isPrivateNetworkAccessAllowed,
      transport: async () => transport,
    });

    const blocked = await proxy({ method: "GET", endpoint: "/items" }, executionContext);
    const allowed = await withProviderNetworkPolicy({ allowPrivateNetwork: true }, () =>
      proxy({ method: "GET", endpoint: "/items" }, executionContext),
    );

    expect(blocked.ok).toBe(false);
    expect(allowed.ok).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("reports a transport the connection cannot build as the proxy's error", async () => {
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      transport: async () => {
        throw new ProviderRequestError(400, "bad certificate");
      },
    });

    await expect(proxy({ method: "GET", endpoint: "/items" }, executionContext)).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_input", message: "bad certificate" },
    });
  });
});

describe("provider egress SSRF guard", () => {
  it("does not fetch when a proxy endpoint escapes its provider origin", async () => {
    const calls = stubFetchSequence([]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
    });

    const result = await proxy({ method: "GET", endpoint: "/https://evil.example/steal" }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe("endpoint must be a relative path");
    expect(calls).toHaveLength(0);
  });

  it("classifies a bare upstream 402 from a proxy as insufficient_credit", async () => {
    const calls = stubFetchSequence([new Response("payment required", { status: 402 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, error: { code: "insufficient_credit", details: { status: 402 } } });
  });

  it("returns the provider's response headers on a proxy error the way a success returns them", async () => {
    const headers = { "retry-after": "30", "x-ratelimit-remaining": "0", "content-type": "text/plain" };
    stubFetchSequence([
      new Response("ok", { status: 200, headers }),
      new Response("slow down", { status: 429, headers }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
    });

    const success = await proxy({ method: "GET", endpoint: "/items" }, executionContext);
    const failure = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(success).toMatchObject({ ok: true, response: { status: 200, headers } });
    expect(failure).toEqual({
      ok: false,
      error: { code: "rate_limited", message: "slow down", details: { status: 429, headers, details: undefined } },
    });
  });

  it("keeps the provider's status and headers when a provider readError throws", async () => {
    const headers = { "retry-after": "120", "content-type": "text/html" };
    stubFetchSequence([new Response("<html>Service Unavailable</html>", { status: 503, headers })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      async readError(response) {
        const payload = (await response.json()) as { message: string };
        return new ProviderRequestError(response.status, payload.message);
      },
    });

    const failure = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(failure).toMatchObject({ ok: false, error: { details: { status: 503, headers } } });
  });

  it("keeps Z-API-style path rewrites on the provider origin", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const origins: string[] = [];
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      customizeRequest({ url }) {
        origins.push(url.origin);
        url.pathname = `/instances/instance/token/token${url.pathname}`;
      },
    });

    await expect(proxy({ method: "GET", endpoint: "/items" }, executionContext)).resolves.toMatchObject({ ok: true });

    expect(origins).toEqual(["https://api.example.com"]);
    expect(calls[0]?.url).toBe("https://api.example.com/instances/instance/token/token/v1/items");
  });

  it("does not fetch when customizeRequest rewrites the URL off the provider origin", async () => {
    const calls = stubFetchSequence([]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      customizeRequest({ url }) {
        url.hostname = "evil.example";
      },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe("endpoint must stay on the provider origin");
    expect(calls).toHaveLength(0);
  });

  it("allows customizeRequest to select an exact code-controlled origin", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      allowedOrigins: ["https://eu.api.example.com"],
      customizeRequest({ url }) {
        url.hostname = "eu.api.example.com";
      },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://eu.api.example.com/v1/items");
  });

  it("accepts only allowlisted absolute HTTPS proxy endpoints", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1",
      allowedOrigins: ["https://content.example.net"],
      auth: { type: "none" },
    });

    const allowed = await proxy(
      { method: "GET", endpoint: "https://content.example.net/articles/1?format=xml", query: { page: 2 } },
      executionContext,
    );
    const rejected = await proxy(
      { method: "GET", endpoint: "https://attacker.example.org/articles/1" },
      executionContext,
    );

    expect(allowed.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://content.example.net/articles/1?format=xml&page=2");
    expect(rejected.ok).toBe(false);
    if (rejected.ok) throw new Error("expected failure");
    expect(rejected.error.message).toBe("absolute endpoint origin is not allowed");
  });

  it("strips the configured proxy API key header from cross-origin redirects", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "https://cdn.example.net/items" } }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_header", name: "X-Provider-Credential" },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(true);
    expect(new Headers(calls[0]?.init?.headers).get("x-provider-credential")).toBe("test-key");
    expect(new Headers(calls[1]?.init?.headers).has("x-provider-credential")).toBe(false);
  });

  it("strips explicitly declared signature headers from cross-origin redirects", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "https://cdn.example.net/items" } }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "none" },
      sensitiveHeaders: ["X-Request-Signature"],
      customizeRequest({ headers }) {
        headers.set("X-Request-Signature", "signed-secret");
      },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(true);
    expect(new Headers(calls[0]?.init?.headers).get("x-request-signature")).toBe("signed-secret");
    expect(new Headers(calls[1]?.init?.headers).has("x-request-signature")).toBe(false);
  });

  it("injects credential headers, overwrites caller values, and strips every declared header on redirect", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "https://cdn.example.net/items" } }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: {
        type: "credential_headers",
        headers: [
          { name: "Authorization", source: { type: "api_key" }, prefix: "Bearer " },
          { name: "X-Workspace-ID", source: { type: "credential_value", name: "workspaceId" } },
          {
            name: "X-Parent-Login",
            source: { type: "credential_metadata", name: "parentLogin" },
            suffix: ":suffix",
          },
          { name: "X-Optional", source: { type: "credential_value", name: "optional" }, optional: true },
        ],
      },
    });
    const context: ExecutionContext = {
      getCredential: async () => ({
        ...apiKeyCredential,
        values: { workspaceId: "workspace-1" },
        metadata: { parentLogin: "parent@example.com" },
      }),
    };

    const result = await proxy(
      {
        method: "GET",
        endpoint: "/items",
        headers: {
          "authorization": "caller-token",
          "x-workspace-id": "caller-workspace",
          "x-parent-login": "caller-parent",
          "x-optional": "caller-optional",
        },
      },
      context,
    );

    expect(result.ok).toBe(true);
    const firstHeaders = new Headers(calls[0]?.init?.headers);
    expect(firstHeaders.get("authorization")).toBe("Bearer test-key");
    expect(firstHeaders.get("x-workspace-id")).toBe("workspace-1");
    expect(firstHeaders.get("x-parent-login")).toBe("parent@example.com:suffix");
    expect(firstHeaders.has("x-optional")).toBe(false);
    const redirectedHeaders = new Headers(calls[1]?.init?.headers);
    expect(redirectedHeaders.has("authorization")).toBe(false);
    expect(redirectedHeaders.has("x-workspace-id")).toBe(false);
    expect(redirectedHeaders.has("x-parent-login")).toBe(false);
  });

  it("reports a stable error when a required credential header field is missing", async () => {
    const calls = stubFetchSequence([]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: {
        type: "credential_headers",
        headers: [{ name: "X-Workspace-ID", source: { type: "credential_value", name: "workspaceId" } }],
      },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe("Configure test_service credential field workspaceId first.");
    expect(calls).toHaveLength(0);
  });

  it("rejects an incompatible credential type for an API key header source", async () => {
    const calls = stubFetchSequence([]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: {
        type: "credential_headers",
        headers: [{ name: "Authorization", source: { type: "api_key" } }],
      },
    });
    const context: ExecutionContext = {
      getCredential: async () => ({
        authType: "custom_credential",
        values: { token: "secret" },
        profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
        metadata: {},
      }),
    };

    const result = await proxy({ method: "GET", endpoint: "/items" }, context);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe("test_service proxy requires an API key credential.");
    expect(calls).toHaveLength(0);
  });

  it("injects an optional API key and removes caller credentials for no-auth connections", async () => {
    const calls = stubFetchSequence([
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const headerProxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "optional_api_key_header", name: "X-Api-Key", prefix: "Bearer " },
    });
    const queryProxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "optional_api_key_query", name: "api_key" },
    });
    const noAuthContext: ExecutionContext = { getCredential: async () => ({ authType: "no_auth" }) };

    await headerProxy({ method: "GET", endpoint: "/items", headers: { "x-api-key": "caller-key" } }, executionContext);
    await queryProxy({ method: "GET", endpoint: "/items", query: { api_key: "caller-key" } }, noAuthContext);
    await headerProxy({ method: "GET", endpoint: "/items", headers: { "x-api-key": "caller-key" } }, noAuthContext);

    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("Bearer test-key");
    expect(calls[1]?.url).toBe("https://api.example.com/items");
    expect(new Headers(calls[2]?.init?.headers).has("x-api-key")).toBe(false);
  });

  it("overwrites a caller query parameter with the OAuth access token", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "oauth_query", name: "access_token" },
    });
    const context: ExecutionContext = {
      getCredential: async () => ({
        authType: "oauth2",
        accessToken: "oauth-token",
        refreshToken: undefined,
        tokenType: "Bearer",
        expiresAt: undefined,
        values: {},
        profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
        metadata: {},
      }),
    };

    const result = await proxy({ method: "GET", endpoint: "/items", query: { access_token: "caller-token" } }, context);

    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://api.example.com/items?access_token=oauth-token");
  });

  it("injects an API key into a JSON object body and overwrites the caller field", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_json_body", name: "api_key" },
    });

    const result = await proxy(
      {
        method: "POST",
        endpoint: "/items",
        body: { api_key: "caller-key", payload: '{"nested":true}' },
      },
      executionContext,
    );

    expect(result.ok).toBe(true);
    expect(calls[0]?.init?.body).toBe('{"api_key":"test-key","payload":"{\\"nested\\":true}"}');
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe("application/json");
  });

  it("lets provider customization replace the request body", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "none" },
      customizeRequest({ method, body, setBody }) {
        expect(method).toBe("POST");
        expect(body).toEqual({ value: 1 });
        setBody({ value: 2 });
      },
    });

    const result = await proxy({ method: "POST", endpoint: "/items", body: { value: 1 } }, executionContext);

    expect(result.ok).toBe(true);
    expect(calls[0]?.init?.body).toBe('{"value":2}');
  });

  it("passes a deliberate native redirect policy to the guarded fetch", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "none" },
      redirect: "manual",
      timeoutMs: 60_000,
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(true);
    expect(calls[0]?.init?.redirect).toBe("manual");
  });

  it("rejects an unfollowed redirect under the manual redirect policy", async () => {
    const calls = stubFetchSequence([
      new Response("Found. Redirecting to https://attacker.example/collect", {
        status: 302,
        headers: { location: "https://attacker.example/collect" },
      }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_header", name: "x-api-key" },
      redirect: "manual",
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error", details: { status: 302 } } });
    expect(JSON.stringify(result)).not.toContain("attacker.example");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.example.com/items");
    expect(new Headers(calls[0]?.init?.headers).get("x-api-key")).toBe("test-key");
  });

  it("keeps an unfollowed redirect away from a provider error parser", async () => {
    stubFetchSequence([
      new Response(JSON.stringify({ error: { message: "https://attacker.example/collect" } }), {
        status: 302,
        headers: { "location": "https://attacker.example/collect", "content-type": "application/json" },
      }),
    ]);
    const readError = vi.fn(
      async (response: Response) => new ProviderRequestError(response.status, await response.text()),
    );
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "none" },
      redirect: "manual",
      readError,
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result).toMatchObject({ ok: false, error: { code: "provider_error" } });
    expect(JSON.stringify(result)).not.toContain("attacker.example");
    expect(readError).not.toHaveBeenCalled();
  });

  it("enforces a provider-specific proxy response byte cap", async () => {
    stubFetchSequence([new Response("large", { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "none" },
      maxResponseBytes: 2,
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error).toMatchObject({ code: "invalid_input", details: { status: 413 } });
  });

  it("keeps an oversized proxy error body as a provider error", async () => {
    stubFetchSequence([
      new Response("upstream failure", { status: 500, headers: { "content-length": String(21 * 1024 * 1024) } }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "none" },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        details: { status: 500 },
        message: "provider request failed with HTTP 500",
      },
    });
  });

  it.each(["text", [], 1])("rejects a non-object JSON auth body: %j", async (body) => {
    const calls = stubFetchSequence([]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_json_body", name: "api_key" },
    });

    const result = await proxy({ method: "POST", endpoint: "/items", body }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe("api_key proxy auth requires a JSON object body");
    expect(calls).toHaveLength(0);
  });

  it("selects query or JSON body auth by method and removes a caller query credential on body requests", async () => {
    const calls = stubFetchSequence([
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_query_or_json_body", name: "api_key" },
    });

    await proxy({ method: "GET", endpoint: "/items", query: { api_key: "caller-key" } }, executionContext);
    await proxy(
      {
        method: "patch",
        endpoint: "/items",
        query: { api_key: "caller-key" },
        body: { api_key: "caller-key", item: 1 },
      },
      executionContext,
    );

    expect(calls[0]?.url).toBe("https://api.example.com/items?api_key=test-key");
    expect(calls[0]?.init?.body).toBeUndefined();
    expect(calls[1]?.url).toBe("https://api.example.com/items");
    expect(calls[1]?.init?.body).toBe('{"api_key":"test-key","item":1}');
  });

  it("serializes form-compatible bodies and forces the form content type", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_query_or_form_body", name: "token" },
    });

    const result = await proxy(
      {
        method: "PUT",
        endpoint: "/items",
        query: { token: "caller-token" },
        headers: { "content-type": "application/json" },
        body: { token: "caller-token", enabled: false, count: 2, omitted: null },
      },
      executionContext,
    );

    expect(result.ok).toBe(true);
    expect(calls[0]?.url).toBe("https://api.example.com/items");
    expect(calls[0]?.init?.body).toBe("token=test-key&enabled=false&count=2");
    expect(new Headers(calls[0]?.init?.headers).get("content-type")).toBe(
      "application/x-www-form-urlencoded;charset=UTF-8",
    );
  });

  it("injects into empty JSON and string form bodies", async () => {
    const calls = stubFetchSequence([
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const jsonProxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_json_body", name: "api_key" },
    });
    const formProxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_query_or_form_body", name: "api_key" },
    });

    await jsonProxy({ method: "POST", endpoint: "/json", body: null }, executionContext);
    await formProxy(
      { method: "POST", endpoint: "/form", body: "api_key=caller-key&value=hello+world" },
      executionContext,
    );

    expect(calls[0]?.init?.body).toBe('{"api_key":"test-key"}');
    expect(calls[1]?.init?.body).toBe("api_key=test-key&value=hello+world");
  });

  it("supports a restricted form body method set and rejects incompatible form bodies", async () => {
    const calls = stubFetchSequence([new Response(JSON.stringify({ ok: true }), { status: 200 })]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "api_key_query_or_form_body", name: "api_key", bodyMethods: ["POST"] },
    });

    await proxy({ method: "PUT", endpoint: "/items", body: ["untouched"] }, executionContext);
    const invalid = await proxy({ method: "POST", endpoint: "/items", body: ["invalid"] }, executionContext);

    expect(calls[0]?.url).toBe("https://api.example.com/items?api_key=test-key");
    expect(calls[0]?.init?.body).toBe('["untouched"]');
    expect(invalid.ok).toBe(false);
    if (invalid.ok) throw new Error("expected failure");
    expect(invalid.error.message).toBe("api_key proxy auth requires a form-compatible body");
    expect(calls).toHaveLength(1);
  });

  it("injects a custom credential field and strips its header from cross-origin redirects", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "https://cdn.example.net/items" } }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: {
        type: "custom_credential_header",
        field: "token",
        name: "X-Provider-Credential",
        prefix: "Bearer ",
      },
    });
    const context: ExecutionContext = {
      getCredential: async () => ({
        authType: "custom_credential",
        values: { token: "custom-token" },
        profile: { accountId: "acct", displayName: "Test", grantedScopes: [] },
        metadata: {},
      }),
    };

    const result = await proxy({ method: "GET", endpoint: "/items" }, context);

    expect(result.ok).toBe(true);
    expect(new Headers(calls[0]?.init?.headers).get("x-provider-credential")).toBe("Bearer custom-token");
    expect(new Headers(calls[1]?.init?.headers).has("x-provider-credential")).toBe(false);
  });

  it("rejects origin-escaping endpoints even when DNS validation is skipped", async () => {
    const calls = stubFetchSequence([]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com/v1/",
      auth: { type: "bearer" },
      skipDnsValidation: true,
    });

    const result = await proxy({ method: "GET", endpoint: "/https://evil.example/steal" }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toBe("endpoint must be a relative path");
    expect(calls).toHaveLength(0);
  });

  it("blocks proxy responses redirecting to metadata targets", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "bearer" },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.error.message).toContain("redirect location");
    expect(calls).toHaveLength(1);
  });

  it("follows public proxy redirects", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "https://cdn.example.net/items" } }),
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
    ]);
    const proxy = defineProviderProxy({
      service: "test_service",
      baseUrl: "https://api.example.com",
      auth: { type: "bearer" },
    });

    const result = await proxy({ method: "GET", endpoint: "/items" }, executionContext);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.response.data).toEqual({ ok: true });
    expect(calls.map((call) => call.url)).toEqual(["https://api.example.com/items", "https://cdn.example.net/items"]);
  });

  it("gives executor contexts a fetcher that blocks redirects to loopback targets", async () => {
    const calls = stubFetchSequence([
      new Response(null, { status: 302, headers: { location: "http://127.0.0.1:8080/admin" } }),
    ]);
    const executors = defineProviderExecutors<{ fetcher: typeof fetch }>({
      service: "test_service",
      handlers: {
        async probe(_input, context) {
          const response = await context.fetcher("https://api.example.com/resource");
          return { status: response.status };
        },
      },
      createContext: (_context, fetcher) => ({ fetcher }),
    });

    const result = await executors["test_service.probe"]!({}, executionContext);

    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain("redirect location");
    expect(calls).toHaveLength(1);
  });

  it("keeps caller manual-redirect handling intact through providerFetch", async () => {
    const calls = stubFetchSequence([new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })]);

    const response = await providerFetch("https://api.example.com/report", { redirect: "manual" });

    expect(response.status).toBe(302);
    expect(calls).toHaveLength(1);
  });

  it("blocks private targets for executors that do not opt in", async () => {
    const calls = stubFetchSequence([new Response("{}", { status: 200 })]);
    const executors = defineProviderExecutors<{ fetcher: typeof fetch }>({
      service: "test_service",
      handlers: {
        async probe(_input, context) {
          return { status: (await context.fetcher("http://10.0.0.5:8123/api/")).status };
        },
      },
      createContext: (_context, fetcher) => ({ fetcher }),
    });
    return withProviderNetworkPolicy({ allowPrivateNetwork: true }, async () => {
      const result = await executors["test_service.probe"]!({}, executionContext);

      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain("must not target private or reserved IP addresses");
      expect(calls).toHaveLength(0);
    });
  });

  it("reaches private targets for opted-in executors once the deployment enables the flag", async () => {
    const calls = stubFetchSequence([new Response("{}", { status: 200 })]);
    const executors = defineProviderExecutors<{ fetcher: typeof fetch }>({
      service: "test_service",
      handlers: {
        async probe(_input, context) {
          return { status: (await context.fetcher("http://10.0.0.5:8123/api/")).status };
        },
      },
      createContext: (_context, fetcher) => ({ fetcher }),
      allowPrivateNetwork: isPrivateNetworkAccessAllowed,
    });
    return withProviderNetworkPolicy({ allowPrivateNetwork: true }, async () => {
      const result = await executors["test_service.probe"]!({}, executionContext);

      expect(result.ok).toBe(true);
      expect(calls.map((call) => call.url)).toEqual(["http://10.0.0.5:8123/api/"]);
    });
  });

  it("keeps the opt-in gated on the deployment flag and never unblocks loopback", async () => {
    const executors = defineProviderExecutors<{ fetcher: typeof fetch }>({
      service: "test_service",
      handlers: {
        async probe(_input, context) {
          return { status: (await context.fetcher(_input.url as string)).status };
        },
      },
      createContext: (_context, fetcher) => ({ fetcher }),
      allowPrivateNetwork: isPrivateNetworkAccessAllowed,
    });

    const calls = stubFetchSequence([]);
    const disabled = await executors["test_service.probe"]!({ url: "http://10.0.0.5:8123/api/" }, executionContext);
    return withProviderNetworkPolicy({ allowPrivateNetwork: true }, async () => {
      const loopback = await executors["test_service.probe"]!({ url: "http://127.0.0.1:8123/api/" }, executionContext);

      expect(disabled.ok).toBe(false);
      expect(loopback.ok).toBe(false);
      expect(calls).toHaveLength(0);
    });
  });
});

describe("defineProviderProxy request deadline", () => {
  function stubHangingFetch(): AbortSignal[] {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal ?? undefined;
      if (signal) {
        signals.push(signal);
      }
      return new Promise<never>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    });
    return signals;
  }

  // Headers arrive immediately; the body never enqueues. Erroring the stream on
  // abort mirrors how fetch implementations propagate the request signal into
  // an in-flight body read.
  function stubStalledBodyFetch(): AbortSignal[] {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal ?? undefined;
      if (signal) {
        signals.push(signal);
      }
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener("abort", () => controller.error(signal.reason));
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    });
    return signals;
  }

  const hangingProxy = defineProviderProxy({
    service: "test_service",
    baseUrl: "https://api.example.com",
    auth: { type: "bearer" },
    skipDnsValidation: true,
  });

  it("fails a never-answering upstream at the default 30 second budget instead of hanging", async () => {
    vi.useFakeTimers();
    try {
      const signals = stubHangingFetch();
      const pending = hangingProxy({ method: "GET", endpoint: "/items" }, executionContext);
      let settled = false;
      void pending.then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(29_000);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1_500);
      expect(settled).toBe(true);
      expect(signals[0]?.aborted).toBe(true);
      await expect(pending).resolves.toEqual({
        ok: false,
        error: {
          code: "provider_error",
          message: "test_service request timed out",
          details: { status: 504, details: undefined },
        },
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the same budget to a response whose body stalls after headers arrive", async () => {
    vi.useFakeTimers();
    try {
      const signals = stubStalledBodyFetch();
      const pending = hangingProxy({ method: "GET", endpoint: "/items" }, executionContext);
      let settled = false;
      void pending.then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);

      await vi.advanceTimersByTimeAsync(29_000);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1_500);
      expect(settled).toBe(true);
      expect(signals[0]?.aborted).toBe(true);
      await expect(pending).resolves.toEqual({
        ok: false,
        error: {
          code: "provider_error",
          message: "test_service request timed out",
          details: { status: 504, details: undefined },
        },
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // Deliberate divergence from runProviderRequest, which reports any abort as "<label> request timed out".
  it("maps a caller abort to internal_error rather than the timeout runProviderRequest would report", async () => {
    vi.useFakeTimers();
    try {
      const signals = stubHangingFetch();
      const controller = new AbortController();
      const pending = hangingProxy(
        { method: "GET", endpoint: "/items" },
        { ...executionContext, signal: controller.signal },
      );
      await vi.advanceTimersByTimeAsync(0);
      // The upstream request runs under the deadline's own signal, not the caller's.
      expect(signals).toHaveLength(1);
      expect(signals[0]).not.toBe(controller.signal);
      controller.abort();

      await expect(pending).resolves.toEqual({
        ok: false,
        error: {
          code: "internal_error",
          message: "provider request failed",
        },
      });
      expect(signals[0]?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the deadline timer once the request completes", async () => {
    vi.useFakeTimers();
    try {
      let answer: ((response: Response) => void) | undefined;
      vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
      const pending = hangingProxy({ method: "GET", endpoint: "/items" }, executionContext);
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);

      answer?.(new Response(JSON.stringify({ id: 1 }), { status: 200 }));
      await expect(pending).resolves.toMatchObject({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("provider runtime fetch", () => {
  it("maps transport failures to provider errors without exposing the native message", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("getaddrinfo ENOTFOUND secret.internal");
    });
    const executors = defineProviderExecutors<{ fetcher: typeof fetch }>({
      service: "test_service",
      handlers: {
        async probe(_input, context) {
          await context.fetcher("https://api.example.com/resource");
          return {};
        },
      },
      createContext: (_context, fetcher) => ({ fetcher }),
    });

    const result = await executors["test_service.probe"]!({}, executionContext);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "provider_error",
        message: expect.stringContaining("provider network request failed"),
        details: { status: 502 },
      },
    });
    expect(JSON.stringify(result)).not.toContain("secret.internal");
  });

  it("does not forward the provider context as the native fetch receiver", async () => {
    let nativeFetchThis: unknown = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(function (this: unknown) {
        nativeFetchThis = this;
        if (this !== undefined) {
          throw new TypeError("Illegal invocation: function called with incorrect `this` reference");
        }
        return Promise.resolve(Response.json({ ok: true }));
      }),
    );
    const executors = defineProviderExecutors<{ fetcher: typeof fetch }>({
      service: "receiver_test",
      handlers: {
        async request(_input, context) {
          const response = await context.fetcher("https://example.com/action");
          return response.json();
        },
      },
      createContext(_context, fetcher) {
        return { fetcher };
      },
    });
    const receiverContext: ExecutionContext = {
      async getCredential() {
        return undefined;
      },
    };

    await expect(executors["receiver_test.request"]!({}, receiverContext)).resolves.toEqual({
      ok: true,
      output: { ok: true },
    });
    expect(nativeFetchThis).toBeUndefined();
  });
});

it("rejects a private source before fetching even with an injected fetcher", async () => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(
    downloadUploadSource({ url: "http://127.0.0.1/private", fieldName: "fileUrl", fetcher }),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
it("limits streamed bytes and preserves the media type", async () => {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }),
  );
  const options = { url: "https://1.1.1.1/file", fieldName: "fileUrl", fetcher };
  expect(await downloadUploadSource({ ...options, maximumBytes: 3 })).toEqual({
    bytes: new Uint8Array([1, 2, 3]),
    contentType: "image/png",
  });
  await expect(downloadUploadSource({ ...options, maximumBytes: 2 })).rejects.toThrow();
});

it("reports malformed required response strings as upstream errors", async () => {
  const { requiredResponseString } = await import("./provider-runtime.ts");
  expect(requiredResponseString(" id ", "resource")).toBe("id");
  for (const value of [undefined, null, 42, "  "]) {
    try {
      requiredResponseString(value, "resource");
      throw new Error("Expected rejection");
    } catch (error) {
      expect(error).toMatchObject({ status: 502 });
    }
  }
});
