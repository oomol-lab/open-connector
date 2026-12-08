import { expect, it } from "vitest";
import { parseStreamingJson } from "./streaming-json.ts";

function parse(text: string, chunkSize = 3) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return parseStreamingJson(
    new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, (offset += chunkSize)));
        offset = Math.min(offset, bytes.length);
      },
    }),
    {
      maxBytes: 4096,
      maxMetadataChars: 2048,
      streamString: () => false,
      consumeString: async () => {
        throw new Error("Unexpected string");
      },
    },
  );
}

it.each([1, 2, 3, 7, 64])("matches JSON parsing across UTF-8 and escaped string boundaries (%s)", async (chunkSize) => {
  const text =
    '{"text":"héllo😀\\n\\u0000\\\"\\\\", "values":[null,true,false,-1.2e+3,[],{}],"__proto__":{"safe":true}}';
  expect(await parse(text, chunkSize)).toEqual(JSON.parse(text));
});

it.each(['{"a":1,}', "[1,]", "true false", '"unterminated', '{"a":01}', '{"a":"\\x"}', '{"a":', '"\n"'])(
  "rejects malformed JSON: %s",
  async (text) => {
    await expect(parse(text)).rejects.toThrow();
  },
);

it("bounds metadata even when selected strings are streamed", async () => {
  await expect(parse('"' + "a".repeat(2050) + '"')).rejects.toThrow("metadata");
});

it("cancels a stalled read when aborted", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const result = parseStreamingJson(
    new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
    {
      maxBytes: 100,
      maxMetadataChars: 100,
      signal: controller.signal,
      streamString: () => false,
      consumeString: async () => undefined,
    },
  );
  controller.abort();
  await expect(result).rejects.toThrow();
  expect(cancelled).toBe(true);
});

it("does not count escaped streamed payload as retained metadata", async () => {
  const body = new Response('{"data":"' + "\\/".repeat(100) + '"}').body!;
  const value = await parseStreamingJson(body, {
    maxBytes: 1000,
    maxMetadataChars: 16,
    streamString: (path) => path[0] === "data",
    consumeString: async (chunks) => {
      let size = 0;
      for await (const chunk of chunks) size += chunk.length;
      return size;
    },
  });
  expect(value).toEqual({ data: 100 });
});
