import { expect, it, vi } from "vitest";
import { searchSpreadsheets } from "./runtime-metadata.ts";

it("groups the entire Drive expression under the spreadsheet filters", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ files: [] }));
  const query = "(name contains 'Q1') or (name contains 'Q2')";
  await searchSpreadsheets({ query }, "fixture-token", fetcher);
  const url = new URL(String(fetcher.mock.calls[0]![0]));
  expect(url.searchParams.get("q")).toBe(
    `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false and (${query})`,
  );
});
