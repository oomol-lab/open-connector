import type { TransitFileStore } from "../../core/types.ts";

import { Validator } from "@cfworker/json-schema";
import { describe, expect, it, vi } from "vitest";
import { bindTransitFilesToScope } from "../../server/files/transit-file-store.ts";
import { provider } from "./definition.ts";
import { gmailActionHandlers } from "./executors.ts";

const context = { userId: "me", accessToken: "raw-token" };
const messageId = "m/a?";
const source = Buffer.concat([
  Buffer.from("From: sender@example.com\r\nSubject: 早上好\r\n\r\n"),
  Buffer.alloc(20_002, 255),
]);
const raw = source.toString("base64url");
const download = gmailActionHandlers.get_raw_message;

function fileStore(streaming: boolean, maxBytes = source.length) {
  let written: Uint8Array | undefined;
  let scope: string | undefined;
  const store: TransitFileStore = {
    maxBytes,
    read: vi.fn(),
    delete: vi.fn(),
    async create(file, access) {
      written = new Uint8Array(await file.arrayBuffer());
      scope = access?.scope;
      return {
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        fileId: "eml",
        downloadUrl: "https://files.example.com/eml",
      };
    },
  };
  if (streaming)
    store.createFromStream = async (file) => {
      const bytes = await new Response(file.body).arrayBuffer();
      return store.create(new File([bytes], file.name, { type: file.mimeType }), { scope: file.scope });
    };
  return { transitFiles: bindTransitFilesToScope(store, "caller"), stored: () => ({ written, scope }) };
}

describe("Gmail raw MIME export", () => {
  it.each([true, false])("preserves original MIME bytes and scope (streaming: %s)", async (streaming) => {
    const { transitFiles, stored } = fileStore(streaming);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ raw, id: messageId }));
    const output = await download({ messageId }, { ...context, fetcher, transitFiles });
    expect(fetcher.mock.calls[0]![0]).toBe(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/m%2Fa%3F?format=raw&fields=id,raw",
    );
    expect(new Headers(fetcher.mock.calls[0]![1]?.headers).get("authorization")).toBe("Bearer raw-token");
    expect(output).toEqual({
      fileId: "eml",
      downloadUrl: "https://files.example.com/eml",
      mimeType: "message/rfc822",
      name: "message.eml",
      sizeBytes: source.length,
    });
    expect(stored().scope).toBe("caller");
    expect(Buffer.from(stored().written!).equals(source)).toBe(true);
    expect(
      new Validator(provider.actions.find((action) => action.name === "get_raw_message")!.outputSchema).validate(output)
        .valid,
    ).toBe(true);
  });

  it.each([
    '{"id":"m/a?","raw":""}',
    '{"id":"wrong","raw":"YQ"}',
    '{"id":"m/a?","data":"YQ"}',
    '{"id":"m/a?","raw":"YQ","raw":"YQ"}',
    '{"id":"m/a?","raw":"YQ="}',
    '{"id":"m/a?","raw":"YQ"',
  ])("does not store malformed or mismatched responses %#", async (body) => {
    const { transitFiles, stored } = fileStore(true);
    await expect(
      download({ messageId }, { ...context, fetcher: async () => new Response(body), transitFiles }),
    ).rejects.toMatchObject({ status: 502 });
    expect(stored().written).toBeUndefined();
  });

  it("checks transit availability and size, and respects cancellation", async () => {
    const { transitFiles, stored } = fileStore(false, source.length - 1);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ id: messageId, raw }));
    await expect(download({ messageId }, { ...context, fetcher })).rejects.toMatchObject({ status: 400 });
    await expect(download({ messageId: "\ud800" }, { ...context, fetcher, transitFiles })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      download({ messageId }, { ...context, fetcher, transitFiles, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ status: 504 });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(download({ messageId }, { ...context, fetcher, transitFiles })).rejects.toMatchObject({ status: 413 });
    expect(stored().written).toBeUndefined();
  });
});
