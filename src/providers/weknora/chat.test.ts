import { expect, it } from "vitest";
import { requestWeKnoraChatStream } from "./chat.ts";
import { createWeKnoraContext } from "./runtime.ts";

function chat(events: Array<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const body = events.map((event) => `event: message\ndata: ${JSON.stringify(event)}\n\n`).join("");
  const context = createWeKnoraContext(
    { baseUrl: "https://weknora.example.com" },
    "key",
    async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
  );
  return requestWeKnoraChatStream(context, "/agent-chat/s-1", "s-1", { query: "Question" }, undefined);
}

it.each(
  [
    [],
    [{ response_type: "heartbeat" }],
    [{ response_type: "answer", content: "Partial", done: true }],
    [
      { response_type: "answer", content: "Partial" },
      { response_type: "stop", done: true },
    ],
  ].map((events) => ({ events })),
)("rejects an unfinished turn: $events", async ({ events }) => {
  await expect(chat(events)).rejects.toMatchObject({
    status: 502,
    message: expect.stringContaining("before completing"),
  });
});

it.each(["Final answer", ""])("uses persisted agent content, including an empty answer: %j", async (finalContent) => {
  const result = await chat([
    { response_type: "answer", content: "Let me check", data: { event_id: "first" } },
    { response_type: "tool_call", data: { tool_name: "knowledge_search" } },
    { response_type: "answer", content: "Superseded", data: { event_id: "second" } },
    { response_type: "progress", data: { event_id: "second" } },
    { response_type: "complete", done: true, data: { final_content: finalContent, usage: { total_tokens: 12 } } },
  ]);
  expect(result).toMatchObject({ answer: finalContent, usage: { total_tokens: 12 } });
});

it("does not hide an error after answer fragments", async () => {
  await expect(
    chat([
      { response_type: "answer", content: "Partial" },
      { response_type: "error", content: "Persistence failed", done: true },
    ]),
  ).rejects.toMatchObject({ status: 502, message: "Persistence failed" });
});

it("keeps the JSON path and rejects unrecognized response types", async () => {
  const reply = { session_id: "s-1", answer: "JSON answer", references: [] };
  const jsonContext = createWeKnoraContext({ baseUrl: "https://weknora.example.com" }, "key", async () =>
    Response.json(reply),
  );
  await expect(
    requestWeKnoraChatStream(jsonContext, "/knowledge-chat/s-1", "s-1", {}, undefined),
  ).resolves.toMatchObject({ answer: "JSON answer" });
  const headerlessContext = createWeKnoraContext(
    { baseUrl: "https://weknora.example.com" },
    "key",
    async () => new Response(JSON.stringify(reply)),
  );
  await expect(
    requestWeKnoraChatStream(headerlessContext, "/knowledge-chat/s-1", "s-1", {}, undefined),
  ).rejects.toMatchObject({ status: 502 });
});
