import { describe, expect, it, vi } from "vitest";
import { buildCellA1 } from "./runtime-shared.ts";
import { aggregateColumnData, lookupSpreadsheetRow, upsertRows } from "./runtime-table.ts";

const spreadsheetId = "spreadsheet-1";
const table = [
  ["id", "total"],
  ["a", "10"],
  ["b", "32"],
];

/** Resolves ranges as Sheets does: an unquoted `Q1` is a cell on the first sheet, `'Q1'` is the sheet. */
function sheetsApi() {
  const writes: Array<{ range: string; values: string[][] }> = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = decodeURIComponent(new URL(String(input)).pathname);
    if (path.endsWith("/values:batchUpdate")) {
      writes.push(...JSON.parse(String(init?.body)).data);
      return Response.json({});
    }
    const range = path.split("/values/")[1];
    if (range === undefined) {
      return Response.json({ sheets: [{ properties: { sheetId: 1, title: "Q1", index: 0 } }] });
    }
    return Response.json(range === "'Q1'" ? { range: "'Q1'!A1:B3", values: table } : { range: "'Q1'!Q1" });
  });
  return { fetcher, writes };
}

describe("Google Sheets tabs named like a cell", () => {
  it.each([
    ["Q1", "'Q1'!B3"],
    ["R1C1", "'R1C1'!B3"],
    ["2024", "'2024'!B3"],
    ["My Sheet", "'My Sheet'!B3"],
    ["Sheet1", "Sheet1!B3"],
  ])("builds a cell range on %s", (title, expected) => {
    expect(buildCellA1(title, 2, 1)).toBe(expected);
  });

  it("finds a row on the default sheet", async () => {
    const { fetcher } = sheetsApi();
    await expect(lookupSpreadsheetRow({ spreadsheetId, query: "b" }, "token", fetcher)).resolves.toEqual({
      found: true,
      rowData: ["b", "32"],
    });
  });

  it("aggregates the whole sheet", async () => {
    const { fetcher } = sheetsApi();
    await expect(
      aggregateColumnData(
        { spreadsheetId, sheetName: "Q1", targetColumn: "total", operation: "sum" },
        "token",
        fetcher,
      ),
    ).resolves.toMatchObject({ result: 42 });
  });

  it("updates the matching row instead of overwriting the top of the table", async () => {
    const { fetcher, writes } = sheetsApi();
    await expect(
      upsertRows(
        { spreadsheetId, sheetName: "Q1", headers: ["id", "total"], keyColumn: "id", rows: [["b", "33"]] },
        "token",
        fetcher,
      ),
    ).resolves.toMatchObject({ rowsUpdated: 1, rowsInserted: 0 });
    expect(writes).toEqual([{ range: "'Q1'!A3:B3", values: [["b", "33"]] }]);
  });
});
