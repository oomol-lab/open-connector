import { describe, expect, it, vi } from "vitest";
import { trelloActionHandlers } from "./runtime.ts";

const activity = "2026-10-15T12:30:00.000Z";

describe("Trello card activity timestamps", () => {
  it("requests and preserves the source activity time when listing cards", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("fields")?.split(",")).toContain("dateLastActivity");
      return Response.json([{ id: "card", name: "Checklist changed", dateLastActivity: activity }]);
    });
    const result = await trelloActionHandlers.list_board_cards(
      { boardId: "board" },
      { auth: { type: "key", apiKey: "test-key", apiToken: "test-token" }, fetcher },
    );
    expect(result).toEqual({ cards: [{ id: "card", name: "Checklist changed", dateLastActivity: activity }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves explicit field selection and omits an unavailable activity time", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("fields")).toBe("name");
      return Response.json([{ id: "card", name: "Name only" }]);
    });
    const result = await trelloActionHandlers.list_board_cards(
      { boardId: "board", fields: ["name"] },
      { auth: { type: "key", apiKey: "test-key", apiToken: "test-token" }, fetcher },
    );
    expect(result).toEqual({ cards: [{ id: "card", name: "Name only" }] });
  });
});
