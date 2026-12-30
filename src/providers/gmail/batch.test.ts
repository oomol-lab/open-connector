import { Validator } from "@cfworker/json-schema";
import { describe, expect, it, vi } from "vitest";
import { defaultProviderRequestTimeoutMs, ProviderDispatchRequestError } from "../provider-runtime.ts";
import { provider } from "./definition.ts";
import { gmailActionHandlers } from "./executors.ts";

const boundary = "batch.reply+one";
const context = { userId: "me", accessToken: "batch-token" };
const read = gmailActionHandlers.batch_get_messages;
const trash = gmailActionHandlers.batch_move_to_trash;

function part(index: number, status: number, resource: unknown, extra = ""): string {
  return [
    "--" + boundary,
    "Content-Type: application/http",
    `Content-ID: <response-item-${index}>`,
    "",
    `HTTP/1.1 ${status} Response`,
    "Content-Type: application/json; charset=UTF-8" + extra,
    "",
    JSON.stringify(resource),
    "",
  ].join("\r\n");
}

function response(...parts: string[]): Response {
  return new Response(parts.join("") + `--${boundary}--\r\n`, {
    headers: { "content-type": `multipart/mixed; boundary="${boundary}"` },
  });
}

describe("Gmail native message batches", () => {
  it("requests selected summary fields once and correlates reordered parts by Content-ID", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      response(
        part(2, 200, { id: "a/b?", threadId: "t", payload: { headers: [{ name: "Subject", value: "项目进展" }] } }),
        part(0, 200, { id: "one", threadId: "thread", snippet: "preview" }),
        part(1, 404, { error: { message: "Private error" } }),
      ),
    );
    const output = await read({ messageIds: ["one", "missing", "a/b?"] }, { ...context, fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://gmail.googleapis.com/batch");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer batch-token");
    const token = headers.get("content-type")!.split("boundary=")[1];
    expect(init?.body).toContain(
      `--${token}\r\nContent-Type: application/http\r\nContent-ID: <item-2>\r\n\r\nGET /gmail/v1/users/me/messages/a%2Fb%3F?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date HTTP/1.1`,
    );
    expect(init?.body).not.toContain("batch-token");
    expect(output).toMatchObject({
      total: 3,
      succeeded: 2,
      failed: 1,
      unknown: 0,
      results: [
        { messageId: "one", outcome: "succeeded", message: { snippet: "preview" } },
        { messageId: "missing", status: 404, outcome: "failed" },
        { messageId: "a/b?", outcome: "succeeded", message: { subject: "项目进展" } },
      ],
    });
    expect(JSON.stringify(output)).not.toContain("Private error");
    const action = provider.actions.find((item) => item.name === "batch_get_messages")!;
    expect(new Validator(action.outputSchema).validate(JSON.parse(JSON.stringify(output))).valid).toBe(true);
  });

  it("returns full body and attachment metadata without inline file bytes", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      response(
        part(0, 200, {
          id: "m",
          threadId: "t",
          payload: {
            mimeType: "multipart/mixed",
            parts: [
              { mimeType: "text/plain", body: { data: Buffer.from("学校").toString("base64url") } },
              { mimeType: "application/pdf", filename: "x.pdf", body: { data: "PRIVATE_ATTACHMENT", size: 42 } },
            ],
          },
        }),
      ),
    );
    const output = await read({ messageIds: ["m"], detail: "full" }, { ...context, fetcher });
    expect(fetcher.mock.calls[0]![1]?.body).toContain("?format=full HTTP/1.1");
    expect(output).toMatchObject({
      results: [{ message: { messageText: "学校", attachmentList: [{ filename: "x.pdf", size: 42 }] } }],
    });
    expect(JSON.stringify(output)).not.toContain("PRIVATE_ATTACHMENT");
  });

  it.each([
    ["batch_move_to_trash", "trash", "destructive"],
    ["batch_untrash_messages", "untrash", "write"],
  ] as const)("runs %s without permanently deleting or replaying writes", async (name, operation, operationType) => {
    const action = provider.actions.find((item) => item.name === name)!;
    expect(action.operationType).toBe(operationType);
    expect(action.requiredScopes).toEqual(["https://www.googleapis.com/auth/gmail.modify"]);
    const fetcher = vi.fn<typeof fetch>(async () =>
      response(
        part(0, 200, { id: "a" }),
        part(1, 429, {}, "\r\nRetry-After: 42"),
        part(2, 403, { error: { errors: [{ reason: "userRateLimitExceeded" }] } }, "\r\nretry-after: 5"),
        part(3, 503, {}),
      ),
    );
    const output = await gmailActionHandlers[name]({ messageIds: ["a", "b", "c", "d"] }, { ...context, fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![1]?.body).toContain(
      `POST /gmail/v1/users/me/messages/d/${operation}?fields=id HTTP/1.1`,
    );
    expect(output).toMatchObject({
      total: 4,
      succeeded: 1,
      failed: 2,
      unknown: 1,
      results: [
        { messageId: "a", status: 200, outcome: "succeeded" },
        { messageId: "b", status: 429, outcome: "failed", code: "rate_limited", retryAfterSeconds: 42 },
        { messageId: "c", status: 403, outcome: "failed", code: "rate_limited", retryAfterSeconds: 5 },
        { messageId: "d", status: 503, outcome: "unknown" },
      ],
    });
    expect(new Validator(action.outputSchema).validate(JSON.parse(JSON.stringify(output))).valid).toBe(true);
  });

  it("never claims success for duplicate, mismatched, missing or malformed replies", async () => {
    const fetcher = async () =>
      response(
        part(0, 200, { id: "a" }),
        part(0, 200, { id: "a" }),
        part(1, 200, { id: "c" }),
        part(3, 200, { id: "d" }).replace("HTTP/1.1", "bad"),
        part(4, 200, { id: "e" }),
      );
    expect(await trash({ messageIds: ["a", "b", "c", "d", "e"] }, { ...context, fetcher })).toMatchObject({
      total: 5,
      unknown: 4,
      succeeded: 1,
      failed: 0,
      results: [
        { messageId: "a", outcome: "unknown" },
        { messageId: "b", outcome: "unknown" },
        { messageId: "c", outcome: "unknown" },
        { messageId: "d", outcome: "unknown" },
        { messageId: "e", outcome: "succeeded" },
      ],
    });
  });

  it("reports lost and truncated write responses as unknown, with no replay", async () => {
    for (const fetcher of [
      vi.fn<typeof fetch>(async () => {
        throw new Error("connection closed");
      }),
      vi.fn<typeof fetch>(
        async () =>
          new Response(part(0, 200, { id: "m" }), {
            headers: { "content-type": `multipart/mixed; boundary=${boundary}` },
          }),
      ),
      vi.fn<typeof fetch>(async () => new Response(null, { status: 500 })),
      vi.fn<typeof fetch>(async () => Response.redirect("https://example.com/redirected", 307)),
    ]) {
      expect(await trash({ messageIds: ["m"] }, { ...context, fetcher })).toMatchObject({
        succeeded: 0,
        failed: 0,
        unknown: 1,
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0]![1]?.redirect).toBe("manual");
    }
  });

  it.each(["batch_move_to_trash", "batch_untrash_messages"] as const)(
    "returns ordered unknown outcomes if %s times out after dispatch",
    async (name) => {
      vi.useFakeTimers();
      try {
        const caller = new AbortController();
        const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
          if (name === "batch_untrash_messages") return new Response(new ReadableStream());
          const signal = init!.signal!;
          return new Promise<Response>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        });
        const result = gmailActionHandlers[name](
          { messageIds: ["b", "a"] },
          { ...context, fetcher, signal: caller.signal },
        );
        const assertion = expect(result).resolves.toEqual({
          total: 2,
          succeeded: 0,
          failed: 0,
          unknown: 2,
          results: [
            { messageId: "b", outcome: "unknown", code: "UnconfirmedBatch" },
            { messageId: "a", outcome: "unknown", code: "UnconfirmedBatch" },
          ],
        });
        await Promise.all([assertion, vi.advanceTimersByTimeAsync(defaultProviderRequestTimeoutMs)]);
        expect(caller.signal.aborted).toBe(false);
        expect(fetcher).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps a timed-out read as an action error", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<typeof fetch>(async () => new Response(new ReadableStream()));
      const result = read({ messageIds: ["m"] }, { ...context, fetcher });
      const assertion = expect(result).rejects.toMatchObject({ status: 504 });
      await Promise.all([assertion, vi.advanceTimersByTimeAsync(defaultProviderRequestTimeoutMs)]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps outer request rejections, dispatch denials and cancellation as action errors", async () => {
    const input = { messageIds: ["m"] };
    await expect(
      trash(input, { ...context, fetcher: async () => new Response(null, { status: 401 }) }),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      trash(input, {
        ...context,
        fetcher: async () => {
          throw new ProviderDispatchRequestError(2);
        },
      }),
    ).rejects.toMatchObject({ status: 429 });
    const fetcher = vi.fn<typeof fetch>();
    await expect(trash(input, { ...context, fetcher, signal: AbortSignal.abort() })).rejects.toMatchObject({
      status: 504,
    });
    expect(fetcher).not.toHaveBeenCalled();
    const abort = new AbortController();
    fetcher.mockImplementation(async (_url, init) => {
      abort.abort();
      init?.signal?.throwIfAborted();
      throw new Error("No signal");
    });
    await expect(trash(input, { ...context, fetcher, signal: abort.signal })).rejects.toMatchObject({ status: 504 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("bounds read responses before parsing any multipart reply", async () => {
    await expect(
      read(
        { messageIds: ["id"] },
        { ...context, fetcher: async () => new Response("text", { headers: { "content-length": "4194305" } }) },
      ),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("rejects ambiguous and invalid IDs before dispatch; accepts 50", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response());
    const ids = Array.from({ length: 50 }, (_, i) => String(i));
    for (const messageIds of [[], ["."], [".."], [" "], ["\ud800"], ["a", " a "], ["x".repeat(257)], [...ids, "51"]])
      await expect(trash({ messageIds }, { ...context, fetcher })).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(await trash({ messageIds: ids }, { ...context, fetcher })).toMatchObject({ total: 50, unknown: 50 });
  });
});
