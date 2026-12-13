import type { ChatGPTContext } from "./runtime.ts";

import { expect, it, vi } from "vitest";
import { chatgptHandlers, conversationMessages } from "./runtime.ts";

function tree(): Record<string, unknown> {
  const message = (id: string, text: string): object => ({
    id,
    author: { role: "user" },
    create_time: 1000,
    update_time: null,
    content: { parts: [text] },
  });
  return {
    current_node: "b",
    mapping: {
      root: { message: null, parent: null },
      a: { message: message("a", "Old branch"), parent: "root" },
      b: { message: message("b", "Active branch"), parent: "root" },
    },
  };
}
it("preserves alternative branches and null dates", () => {
  const messages = conversationMessages(tree(), "thread");
  expect(messages).toMatchObject([
    { id: "a", active: false, text: "Old branch", updatedAt: null },
    { id: "b", active: true, text: "Active branch", updatedAt: null },
  ]);
  expect(messages[0]!.createdAt).toBe("1970-01-01T00:16:40.000Z");
});
it("message pagination survives new nodes without invalidating a durable cursor", async () => {
  const data = tree();
  const context: ChatGPTContext = {
    read: vi.fn(async () => ({ accountId: "user:workspace", data })),
  };
  await expect(chatgptHandlers.list_messages!({ conversationId: "thread", limit: 1 }, context)).resolves.toMatchObject({
    messages: [{ id: "a" }],
    nextCursor: "a",
  });
  await expect(
    chatgptHandlers.list_messages!({ conversationId: "thread", limit: 1, cursor: "a" }, context),
  ).resolves.toMatchObject({ messages: [{ id: "b" }], nextCursor: null });
});
it("preserves browser failures rather than claiming empty history", async () => {
  const read = vi.fn(async () => {
    throw new Error("Browser disconnected");
  });
  await expect(chatgptHandlers.get_profile!({}, { read })).rejects.toThrow("Browser disconnected");
  expect(read).toHaveBeenCalledTimes(1);
});
it("checks archive pagination including the server's page-relative total", async () => {
  const context: ChatGPTContext = {
    read: vi.fn(async (path: string) => {
      const parsed = new URL(path, "https://chatgpt.com/backend-api/");
      expect(parsed.searchParams.get("is_archived")).toBe("true");
      expect(parsed.searchParams.get("offset")).toBe("100");
      return {
        accountId: "user:workspace",
        data: { items: [{ id: "thread", title: "Synthetic", create_time: "2020-01-01T00:00:00Z" }], total: 102 },
      };
    }),
  };
  await expect(
    chatgptHandlers.list_conversations!({ archived: true, limit: 1, cursor: "100" }, context),
  ).resolves.toMatchObject({
    conversations: [{ id: "thread", createdAt: "2020-01-01T00:00:00.000Z" }],
    nextCursor: "101",
  });
});
