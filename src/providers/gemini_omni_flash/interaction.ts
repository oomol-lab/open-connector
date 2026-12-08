import type { TransitFileUpload } from "../../core/types.ts";
import type { ApiKeyProviderContext } from "../provider-executors.ts";

import { base64Bytes, compactObject, looseArray, optionalRecord, optionalString } from "../../core/cast.ts";
import { storeResponseInTransit } from "../../core/request.ts";
import { parseStreamingJson } from "../../core/streaming-json.ts";
import { providerResponseError, requiredResponseRecord } from "../provider-runtime.ts";
import { deliverOmniVideo } from "./media.ts";
import { maximumBufferedMediaBytes, readOmniResponse } from "./response.ts";

/** Decode complete base64 quartets only, retaining at most one partial quartet. */
async function* decodeVideo(chunks: AsyncIterable<string>): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  let pending = "";
  let padded = false;
  for await (const chunk of chunks) {
    if (!chunk) continue;
    if (padded) throw providerResponseError("Data follows base64 padding");
    pending += chunk;
    const length = pending.length - (pending.length % 4);
    if (!length) continue;
    const block = pending.slice(0, length);
    pending = pending.slice(length);
    padded = block.includes("=");
    yield base64Bytes(block, "Google video", providerResponseError);
    if (padded && pending) throw providerResponseError("Data follows base64 padding");
  }
  if (pending) yield base64Bytes(pending, "Google video", providerResponseError);
}

export async function readOmniInteractionResult(
  taskId: string,
  response: Response,
  context: ApiKeyProviderContext,
): Promise<Record<string, unknown>> {
  if (!response.ok) await readOmniResponse(response);
  if (!response.body) throw providerResponseError("Empty Gemini interaction response");
  const store = context.transitFiles!;
  const files = new Map<unknown, TransitFileUpload>();
  let retained: TransitFileUpload | undefined;
  const maxBytes = Math.min(store.maxBytes, store.createFromStream ? 100 * 1024 * 1024 : maximumBufferedMediaBytes);
  try {
    const task = requiredResponseRecord(
      await parseStreamingJson(response.body, {
        maxBytes: 140 * 1024 * 1024,
        maxMetadataChars: 1024 * 1024,
        signal: context.signal,
        streamString: (path) =>
          path.length === 5 &&
          path[0] === "steps" &&
          typeof path[1] === "number" &&
          path[2] === "content" &&
          typeof path[3] === "number" &&
          path[4] === "data",
        consumeString: async (chunks) => {
          if (files.size >= 16) throw providerResponseError("Too many inline media items");
          const iterator = decodeVideo(chunks);
          const body = new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                const next = await iterator.next();
                if (next.done) controller.close();
                else controller.enqueue(next.value);
              },
              async cancel() {
                await iterator.return(undefined);
              },
            },
            { highWaterMark: 0 },
          );
          const stored = await storeResponseInTransit(new Response(body), store, {
            maxBytes,
            name: "omni-video.mp4",
            mimeType: "video/mp4",
            fieldName: "Google video",
            createError: providerResponseError,
            signal: context.signal,
          });
          const token = {};
          files.set(token, stored);
          return token;
        },
      }),
      "Gemini interaction",
    );
    if (task.status === "in_progress") return { taskId, state: "processing" };
    if (task.status === "failed" || task.status === "cancelled" || task.status === "incomplete") {
      const error = looseArray(task.errors)
        .map(optionalRecord)
        .find((item) => item?.message || item?.code);
      return {
        taskId,
        state: "failed",
        error: compactObject({
          code: optionalString(error?.code),
          message: optionalString(error?.message) ?? `Interaction ${task.status}`,
        }),
      };
    }
    if (task.status !== "completed") throw providerResponseError(`Unexpected interaction status: ${task.status}`);
    const video = looseArray(task.steps)
      .map(optionalRecord)
      .filter((step) => step?.type === "model_output")
      .flatMap((step) => looseArray(step?.content))
      .map(optionalRecord)
      .findLast((item) => item?.type === "video");
    if (!video) throw providerResponseError("Gemini Omni returned no video");
    const stored = files.get(video.data);
    if (stored) {
      if (!stored.sizeBytes) throw providerResponseError("Google returned an empty video");
      retained = stored;
      return {
        taskId,
        state: "succeeded",
        videoUrl: stored.downloadUrl,
        fileSize: stored.sizeBytes,
        contentType: stored.mimeType,
      };
    }
    const delivered = await deliverOmniVideo(video, context);
    return { taskId, ...delivered };
  } finally {
    await Promise.all(
      [...files.values()]
        .filter((file) => file !== retained)
        .map((file) => store.delete(file.fileId).catch(() => false)),
    );
  }
}
